import "server-only";
import sharp from "sharp";
import {
  closestAspectRatio,
  creditsFor,
  generationSizeForRatio,
  getPreset,
  resolveSize,
  type GenerateRequest,
  type GenerationKind,
  type GenerationMode,
} from "@atelier/shared";
import { serviceDb, parseVector, type TxSql } from "./db";
import { adjustCredits } from "./credits";
import { enqueue } from "./jobs";
import { ingestImage, loadAssetBytes, type AssetRow } from "./assets";
import { imageProvider, type RefImage } from "./providers/image";
import { activeTaste, tasteById } from "./taste/repo";
import { resolveTrack } from "./taste/tracks";
import { recordPrediction } from "./taste/accuracy";
import { predictDraftPick } from "./taste/predict";
import { assemblePrompt, brandMatch, pickReferences, type AssembledPrompt } from "./taste/prompt";
import { fitToSize } from "./fit";
import { embedAssetNow, analyzeAssetNow } from "./processing";
import { flaggedSlots, grammarText, harnessActive, loadClaudeImages, mergeRefinement, planPrompt, reviewOutputs } from "./taste/harness";
import type { Critique } from "@atelier/shared";
import { env } from "./env";
import { badRequest, notFound } from "./http";

export function kindForMode(mode: GenerationMode): GenerationKind {
  return mode === "references" ? "generate" : mode;
}

export function outputsFor(mode: GenerationMode, requested: number): number {
  return ["inpaint", "expand", "remove_bg", "upscale"].includes(mode) ? 1 : requested;
}

interface KitRow {
  brand_name: string | null;
  do_list: string[];
  dont_list: string[];
  fonts: { family: string; role?: string }[];
  colors: { hex: string; role?: string }[];
}

export interface GenerationPlan {
  kind: GenerationKind;
  numOutputs: number;
  credits: number;
  size: { id: string; width: number; height: number; label: string };
  assembled: AssembledPrompt;
  refs: string[];
  tasteId: string | null;
  /** The taste profile (track) this generation uses; null when taste is off. */
  trackId: string | null;
  model: string;
}

/**
 * Validate the request against the workspace and assemble the final prompt.
 * No writes: the Studio's advanced drawer previews this before you spend credits.
 */
export async function planGeneration(req: GenerateRequest, userId?: string | null): Promise<GenerationPlan> {
  const sql = serviceDb();
  const kind = kindForMode(req.mode);
  const numOutputs = outputsFor(req.mode, req.num_outputs);
  const credits = creditsFor(kind, numOutputs, req.quality);

  let source: (Pick<AssetRow, "id" | "width" | "height" | "workspace_id" | "status">) | null = null;
  if (req.source_asset_id) {
    const [s] = await sql<Pick<AssetRow, "id" | "width" | "height" | "workspace_id" | "status">[]>`
      select id, width, height, workspace_id, status from assets where id = ${req.source_asset_id}`;
    if (!s || s.workspace_id !== req.workspace_id || s.status !== "active") throw notFound("Source image not found");
    source = s;
  }
  if (req.reference_asset_ids.length) {
    const ok = await sql<{ id: string }[]>`select id from assets where id = any(${req.reference_asset_ids}) and workspace_id = ${req.workspace_id} and status = 'active'`;
    if (ok.length !== new Set(req.reference_asset_ids).size) throw badRequest("Some reference images are not in this workspace");
  }
  if (req.board_id) {
    // Not a board in the bin, and not someone else's private board.
    const [b] = await sql`select id from boards where id = ${req.board_id} and workspace_id = ${req.workspace_id} and deleted_at is null
      and (visibility = 'workspace' or created_by = ${userId ?? null})`;
    if (!b) throw notFound("Board not found");
  }
  if (req.campaign_id) {
    const [c] = await sql`select id from campaigns where id = ${req.campaign_id} and workspace_id = ${req.workspace_id}`;
    if (!c) throw notFound("Campaign not found");
  }

  // The taste profile (track) to generate with: the one asked for, when this person may use it, else the brand default.
  // A personal profile is only ever used for its owner: with no user to check against (a preview
  // called without one) the brand default is used instead.
  let track = req.use_taste ? await resolveTrack(req.workspace_id, req.taste_track_id, userId) : null;
  if (track?.kind === "personal" && track.owner_user_id !== userId) {
    if (userId) throw notFound("Taste profile not found");
    track = await resolveTrack(req.workspace_id, null);
  }
  const taste = track ? await activeTaste(req.workspace_id, null, track.id) : null;
  const [kit] = await sql<KitRow[]>`select brand_name, do_list, dont_list, fonts, colors from brand_kits where workspace_id = ${req.workspace_id}`;
  let size: { id: string; width: number; height: number; label: string };
  if (["edit", "inpaint", "remove_bg", "upscale"].includes(req.mode) && source) {
    size = { id: "source", width: source.width ?? 1024, height: source.height ?? 1024, label: "Same as source" };
  } else {
    const r = resolveSize(req.size_preset);
    size = { ...r, label: getPreset(r.id)?.label ?? `Custom ${r.width}×${r.height}` };
  }
  const assembled = assemblePrompt({
    userPrompt: req.prompt,
    mode: req.mode,
    taste,
    kit: kit ?? { brand_name: null, do_list: [], dont_list: [], fonts: [] },
    size,
    useTaste: req.use_taste,
  });
  const refs = ["generate", "references", "variation", "edit"].includes(req.mode)
    ? pickReferences(req.reference_asset_ids, req.mode === "edit" ? [] : taste?.reference_asset_ids ?? [], req.source_asset_id ? 9 : 10)
    : [];
  const model = imageProvider().modelFor(kind === "variation" ? "edit" : kind === "generate" ? "generate" : kind, req.quality, refs.length > 0);
  return { kind, numOutputs, credits, size, assembled, refs, tasteId: taste?.id ?? null, trackId: track?.id ?? null, model };
}

/**
 * Validate, assemble the prompt, reserve credits and enqueue. The generation
 * row and the credit reservation are written in one transaction.
 */
export async function startGeneration(userId: string, req: GenerateRequest): Promise<{ generationId: string; finalPrompt: string; negativePrompt: string; credits: number; width: number; height: number }> {
  const sql = serviceDb();
  const { kind, numOutputs, credits, size, assembled, refs, tasteId, trackId, model } = await planGeneration(req, userId);
  const generationId = await sql.begin(async (tx: TxSql) => {
    const [g] = await tx<{ id: string }[]>`
      insert into generations (workspace_id, board_id, campaign_id, user_id, kind, prompt, final_prompt, negative_prompt, model,
        size_preset, width, height, num_outputs, source_asset_id, reference_asset_ids, taste_profile_id, credits_used, params)
      values (${req.workspace_id}, ${req.board_id ?? null}, ${req.campaign_id ?? null}, ${userId}, ${kind}, ${req.prompt},
        ${assembled.finalPrompt}, ${assembled.negativePrompt}, ${model},
        ${size.id}, ${size.width}, ${size.height}, ${numOutputs}, ${req.source_asset_id ?? null}, ${refs}, ${tasteId},
        ${credits}, ${tx.json({ mode: req.mode, quality: req.quality, upscale_factor: req.upscale_factor, has_mask: Boolean(req.mask_data_url), anchor: req.anchor ?? null, user_reference_ids: req.reference_asset_ids, taste_track_id: trackId } as never)})
      returning id`;
    await adjustCredits(req.workspace_id, -credits, `reserve:${req.mode}`, { generationId: g!.id, tx });
    return g!.id;
  });

  if (req.mask_data_url) {
    const { storage } = await import("./storage");
    const mask = Buffer.from(req.mask_data_url.split(",")[1] ?? "", "base64");
    await storage().put("assets", `${req.workspace_id}/masks/${generationId}.png`, mask, "image/png");
  }
  await enqueue("runGeneration", { generationId }, req.workspace_id);
  return { generationId, finalPrompt: assembled.finalPrompt, negativePrompt: assembled.negativePrompt, credits, width: size.width, height: size.height };
}

interface GenRow {
  prompt: string;
  model: string;
  id: string;
  workspace_id: string;
  user_id: string | null;
  board_id: string | null;
  kind: GenerationKind;
  final_prompt: string;
  negative_prompt: string | null;
  width: number;
  height: number;
  num_outputs: number;
  source_asset_id: string | null;
  reference_asset_ids: string[];
  taste_profile_id: string | null;
  credits_used: number;
  status: string;
  params: { mode: GenerationMode; quality: "draft" | "final"; upscale_factor?: 2 | 4; has_mask?: boolean; user_reference_ids?: string[] };
}

async function loadRefs(ids: string[], maxSide = 1024): Promise<RefImage[]> {
  if (ids.length === 0) return [];
  const rows = await serviceDb()<Pick<AssetRow, "id" | "storage_path" | "hotlink_url" | "mime">[]>`
    select id, storage_path, hotlink_url, mime from assets where id = any(${ids}) and status = 'active'`;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: RefImage[] = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) continue;
    try {
      const { buffer, mime } = await loadAssetBytes(r);
      // References are temporary inputs: downscale to keep requests small.
      const resized = sharp(buffer).rotate().resize(maxSide, maxSide, { fit: "inside", withoutEnlargement: true });
      out.push(
        mime === "image/png"
          ? { buffer: await resized.png().toBuffer(), mime: "image/png" }
          : { buffer: await resized.jpeg({ quality: 90 }).toBuffer(), mime: "image/jpeg" },
      );
    } catch (e) {
      console.warn(`[generation] skipping reference ${id}:`, e instanceof Error ? e.message : e);
    }
  }
  return out;
}

/** runGeneration job: call the provider, size outputs exactly, store, score, settle credits. */
export async function runGeneration(generationId: string): Promise<void> {
  const sql = serviceDb();
  const [g] = await sql<GenRow[]>`select * from generations where id = ${generationId}`;
  if (!g) throw new Error("generation not found");
  if (g.status === "done") return;
  await sql`update generations set status = 'running' where id = ${generationId}`;
  const provider = imageProvider();
  const mode = g.params.mode;
  try {
    // The exact version the plan was made with (its track may have moved on since).
    const taste = g.taste_profile_id ? await tasteById(g.taste_profile_id) : null;
    const [kit] = await sql<KitRow[]>`select brand_name, do_list, dont_list, fonts, colors from brand_kits where workspace_id = ${g.workspace_id}`;
    const palette = (taste?.palette.map((p) => p.hex) ?? []).concat(kit?.colors.map((c) => c.hex) ?? []);
    const ratio = closestAspectRatio(g.width, g.height);
    // Taste harness v2: Claude directs (prompt + references) and later judges the outputs.
    const harness = harnessActive(provider.name) && (mode === "generate" || mode === "references" || mode === "variation") && g.params.quality === "final";
    let finalPrompt = g.final_prompt;
    let negative = g.negative_prompt;
    let refIds = g.reference_asset_ids.filter((id) => id !== g.source_asset_id);
    const harnessLog: Record<string, unknown> = {};
    if (harness) {
      const plan = await planPrompt({
        workspaceId: g.workspace_id, userPrompt: g.prompt, mode: mode as "generate" | "references" | "variation",
        width: g.width, height: g.height, ratio, imageModel: g.model,
        taste: taste ? { style_brief: taste.style_brief, negative_brief: taste.negative_brief, grammar: taste.grammar, palette: taste.palette, dimensions: taste.dimensions } : null,
        candidateIds: refIds, userSelectedIds: (g.params.user_reference_ids ?? []).filter((id) => id !== g.source_asset_id),
      });
      if (plan) {
        Object.assign(harnessLog, { assembled_prompt: g.final_prompt, rationale: plan.rationale });
        finalPrompt = plan.prompt;
        negative = plan.avoid || negative;
        refIds = plan.referenceIds;
        await sql`update generations set final_prompt = ${finalPrompt}, negative_prompt = ${negative}, reference_asset_ids = ${refIds}
          where id = ${g.id}`;
      }
    }
    const refs = await loadRefs(refIds);
    const source = g.source_asset_id ? (await loadRefs([g.source_asset_id], 4096))[0] ?? null : null;
    if (g.source_asset_id && !source) throw new Error("source image unavailable");
    let outputs: Buffer[];
    const native = generationSizeForRatio(ratio);
    const generateWith = (prompt: string, n: number) =>
      provider.generate({ prompt, negativePrompt: negative ?? undefined, width: native.width, height: native.height, aspectRatio: ratio, numImages: n, references: refs, quality: g.params.quality, palette }, g.workspace_id);
    switch (mode) {
      case "generate":
      case "references": {
        outputs = await generateWith(finalPrompt, g.num_outputs);
        break;
      }
      case "variation":
      case "edit":
        outputs = await provider.edit({ prompt: finalPrompt, source: source!, references: refs, numImages: g.num_outputs, aspectRatio: ratio, palette }, g.workspace_id);
        break;
      case "inpaint": {
        const { storage } = await import("./storage");
        const mask = await storage().get("assets", `${g.workspace_id}/masks/${g.id}.png`);
        outputs = await provider.inpaint({ prompt: g.final_prompt, source: source!, mask, palette }, g.workspace_id);
        break;
      }
      case "expand":
        outputs = [await provider.expand({ prompt: g.final_prompt, source: source!, width: g.width, height: g.height }, g.workspace_id)];
        break;
      case "remove_bg":
        outputs = [await provider.removeBackground(source!, g.workspace_id)];
        break;
      case "upscale":
        outputs = [await provider.upscale(source!, g.params.upscale_factor ?? 2, g.workspace_id)];
        break;
    }
    outputs = outputs.slice(0, g.num_outputs);
    if (outputs.length === 0) throw new Error("provider returned no images");

    const exact = ["generate", "references", "variation", "expand"].includes(mode);
    const origin = ["generate", "references", "variation"].includes(mode) ? "generated" : "edited";
    const sizeAll = (bufs: Buffer[]) => Promise.all(bufs.map(async (b) => (exact ? (await fitToSize(b, g.width, g.height, { mode: "smart" })).buffer : b)));
    let finals = await sizeAll(outputs);

    // judge, and once redo what falls short: the regenerated image replaces the original only if it scores higher.
    let reviews: (Critique["outputs"][number] & { refined?: boolean })[] | null = null;
    if (harness) {
      const references = [...(await loadClaudeImages(refIds.slice(0, 3), 384)).values()];
      const ctx = { workspaceId: g.workspace_id, userPrompt: g.prompt, brand: grammarText(taste), negativeBrief: negative ?? "", references };
      const first = await reviewOutputs(finals, { ...ctx, prompt: finalPrompt });
      if (first) {
        reviews = first.outputs;
        const flagged = flaggedSlots(first.outputs);
        if (env().TASTE_REFINE_ROUNDS > 0 && flagged.length && mode !== "variation" && first.revised_prompt.trim() !== finalPrompt.trim()) {
          try {
            const again = await sizeAll((await generateWith(first.revised_prompt, flagged.length)).slice(0, flagged.length));
            const second = await reviewOutputs(again, { ...ctx, prompt: first.revised_prompt });
            if (second) {
              const merged = mergeRefinement(
                finals.map((item, i) => ({ item, review: first.outputs[i]! })),
                flagged,
                again.map((item, j) => ({ item, review: second.outputs[j]! })),
              );
              finals = merged.map((m) => m.item);
              reviews = merged.map((m) => ({ ...m.review, refined: m.refined }));
              Object.assign(harnessLog, { revised_prompt: first.revised_prompt, retried: flagged.length, replaced: merged.filter((m) => m.refined).length });
            }
          } catch (e) {
            console.warn("[harness] refinement round failed, keeping the first set:", e instanceof Error ? e.message : e);
          }
        }
      }
    }

    const assetIds: string[] = [];
    const scores: { asset_id: string; score: number; embedding_score: number | null; palette_score: number; flagged: boolean; critic?: unknown }[] = [];
    for (const [i, sized] of finals.entries()) {
      const { id } = await ingestImage({
        workspaceId: g.workspace_id,
        userId: g.user_id,
        asService: true,
        buffer: sized,
        origin,
        license: "generated",
        caption: (g.prompt.trim() || finalPrompt.split("\n")[0]?.replace(/^Task:\s*/, "") || "").slice(0, 300) || null,
        generationId: g.id,
        skipJobs: true,
      });
      await embedAssetNow(id);
      await analyzeAssetNow(id, { skipTasteCheck: true });
      const [a] = await sql<{ embedding: string | null; palette: { hex: string; proportion: number }[] | null }[]>`
        select embedding::text as embedding, palette from assets where id = ${id}`;
      const m = brandMatch(
        { embedding: parseVector(a?.embedding), palette: a?.palette ?? [] },
        { centroid: taste?.centroid ?? null, palette: taste?.palette ?? kit?.colors ?? [] },
        env().BRAND_MATCH_THRESHOLD,
      );
      // Claude's review, when there is one, is the brand match people see; the embedding score is kept beside it.
      const review = reviews?.[i];
      const score = review ? Math.round(review.score) / 100 : m.score;
      const flagged = review ? review.score < env().BRAND_MATCH_THRESHOLD * 100 || review.defects.length > 0 : m.flagged;
      await sql`update assets set brand_match = ${score} where id = ${id}`;
      assetIds.push(id);
      scores.push({ asset_id: id, score, embedding_score: m.embeddingScore, palette_score: m.paletteScore, flagged, ...(review ? { critic: review } : {}) });
    }
    // Refund the unused part when the provider returned fewer images than reserved.
    const perImage = g.num_outputs > 0 ? g.credits_used / g.num_outputs : 0;
    const refund = Math.floor(perImage * (g.num_outputs - assetIds.length));
    if (refund > 0) await adjustCredits(g.workspace_id, refund, "refund:partial", { generationId: g.id });
    await sql`update generations set status = 'done', output_asset_ids = ${assetIds}, scores = ${sql.json(scores as never)},
      credits_used = credits_used - ${refund}, finished_at = now(),
      params = params || ${sql.json((Object.keys(harnessLog).length || reviews ? { harness: { ...harnessLog, reviewed: Boolean(reviews) } } : {}) as never)}
      where id = ${g.id}`;
    // Prediction accuracy: the draft ranked closest to the taste is the app's guess at what the person will pick.
    // It is resolved by their first approval or favourite among these drafts (app/api/taste/feedback).
    if (taste && scores.length >= 2 && ["generate", "references", "variation"].includes(mode)) {
      const predicted = scores.reduce((best, s) => (s.score > best.score ? s : best), scores[0]!);
      await recordPrediction({
        workspaceId: g.workspace_id, trackId: taste.track_id, userId: g.user_id, context: "draft_rank", subjectId: g.id,
        candidates: assetIds, predictedId: predicted.asset_id, meta: { scores: scores.map((s) => ({ asset_id: s.asset_id, score: s.score })) },
      }).catch((e: unknown) => console.warn("[taste] could not record the prediction:", e instanceof Error ? e.message : e));
      // The preference model's own guess (local, no Claude), stored now so it exists before anyone sees the drafts.
      await predictDraftPick({ workspaceId: g.workspace_id, generationId: g.id, userId: g.user_id }).catch(() => null);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await sql.begin(async (tx: TxSql) => {
      const [cur] = await tx<{ status: string }[]>`select status from generations where id = ${g.id} for update`;
      if (cur?.status === "failed") return;
      await tx`update generations set status = 'failed', error = ${msg.slice(0, 1000)}, finished_at = now() where id = ${g.id}`;
      if (g.credits_used > 0) await adjustCredits(g.workspace_id, g.credits_used, "refund:failed", { generationId: g.id, tx });
    });
    throw err;
  }
}
