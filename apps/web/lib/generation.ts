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
import { activeTaste } from "./taste/repo";
import { assemblePrompt, brandMatch, pickReferences, type AssembledPrompt } from "./taste/prompt";
import { fitToSize } from "./fit";
import { embedAssetNow, analyzeAssetNow } from "./processing";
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
  model: string;
}

/**
 * Validate the request against the workspace and assemble the final prompt.
 * No writes: the Studio's advanced drawer previews this before you spend credits.
 */
export async function planGeneration(req: GenerateRequest): Promise<GenerationPlan> {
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
    const [b] = await sql`select id from boards where id = ${req.board_id} and workspace_id = ${req.workspace_id}`;
    if (!b) throw notFound("Board not found");
  }
  if (req.campaign_id) {
    const [c] = await sql`select id from campaigns where id = ${req.campaign_id} and workspace_id = ${req.workspace_id}`;
    if (!c) throw notFound("Campaign not found");
  }

  const taste = req.use_taste ? await activeTaste(req.workspace_id) : null;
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
  return { kind, numOutputs, credits, size, assembled, refs, tasteId: taste?.id ?? null, model };
}

/**
 * Validate, assemble the prompt, reserve credits and enqueue. The generation
 * row and the credit reservation are written in one transaction.
 */
export async function startGeneration(userId: string, req: GenerateRequest): Promise<{ generationId: string; finalPrompt: string; negativePrompt: string; credits: number; width: number; height: number }> {
  const sql = serviceDb();
  const { kind, numOutputs, credits, size, assembled, refs, tasteId, model } = await planGeneration(req);
  const generationId = await sql.begin(async (tx: TxSql) => {
    const [g] = await tx<{ id: string }[]>`
      insert into generations (workspace_id, board_id, campaign_id, user_id, kind, prompt, final_prompt, negative_prompt, model,
        size_preset, width, height, num_outputs, source_asset_id, reference_asset_ids, taste_profile_id, credits_used, params)
      values (${req.workspace_id}, ${req.board_id ?? null}, ${req.campaign_id ?? null}, ${userId}, ${kind}, ${req.prompt},
        ${assembled.finalPrompt}, ${assembled.negativePrompt}, ${model},
        ${size.id}, ${size.width}, ${size.height}, ${numOutputs}, ${req.source_asset_id ?? null}, ${refs}, ${tasteId},
        ${credits}, ${tx.json({ mode: req.mode, quality: req.quality, upscale_factor: req.upscale_factor, has_mask: Boolean(req.mask_data_url), anchor: req.anchor ?? null } as never)})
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
  params: { mode: GenerationMode; quality: "draft" | "final"; upscale_factor?: 2 | 4; has_mask?: boolean };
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
    const taste = g.taste_profile_id ? await activeTaste(g.workspace_id) : null;
    const [kit] = await sql<KitRow[]>`select brand_name, do_list, dont_list, fonts, colors from brand_kits where workspace_id = ${g.workspace_id}`;
    const palette = (taste?.palette.map((p) => p.hex) ?? []).concat(kit?.colors.map((c) => c.hex) ?? []);
    const refs = await loadRefs(g.reference_asset_ids.filter((id) => id !== g.source_asset_id));
    const source = g.source_asset_id ? (await loadRefs([g.source_asset_id], 4096))[0] ?? null : null;
    if (g.source_asset_id && !source) throw new Error("source image unavailable");
    let outputs: Buffer[];
    const ratio = closestAspectRatio(g.width, g.height);
    switch (mode) {
      case "generate":
      case "references": {
        const native = generationSizeForRatio(ratio);
        outputs = await provider.generate({ prompt: g.final_prompt, negativePrompt: g.negative_prompt ?? undefined, width: native.width, height: native.height, aspectRatio: ratio, numImages: g.num_outputs, references: refs, quality: g.params.quality, palette }, g.workspace_id);
        break;
      }
      case "variation":
      case "edit":
        outputs = await provider.edit({ prompt: g.final_prompt, source: source!, references: refs, numImages: g.num_outputs, aspectRatio: ratio, palette }, g.workspace_id);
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
    const assetIds: string[] = [];
    const scores: { asset_id: string; score: number; embedding_score: number | null; palette_score: number; flagged: boolean }[] = [];
    for (const out of outputs) {
      const sized = exact ? (await fitToSize(out, g.width, g.height, { mode: "smart" })).buffer : out;
      const { id } = await ingestImage({
        workspaceId: g.workspace_id,
        userId: g.user_id,
        asService: true,
        buffer: sized,
        origin,
        license: "generated",
        caption: g.final_prompt.split("\n")[0]?.replace(/^Task:\s*/, "").slice(0, 300) ?? null,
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
      await sql`update assets set brand_match = ${m.score} where id = ${id}`;
      assetIds.push(id);
      scores.push({ asset_id: id, score: m.score, embedding_score: m.embeddingScore, palette_score: m.paletteScore, flagged: m.flagged });
    }
    // Refund the unused part when the provider returned fewer images than reserved.
    const perImage = g.num_outputs > 0 ? g.credits_used / g.num_outputs : 0;
    const refund = Math.floor(perImage * (g.num_outputs - assetIds.length));
    if (refund > 0) await adjustCredits(g.workspace_id, refund, "refund:partial", { generationId: g.id });
    await sql`update generations set status = 'done', output_asset_ids = ${assetIds}, scores = ${sql.json(scores as never)},
      credits_used = credits_used - ${refund}, finished_at = now() where id = ${g.id}`;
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
