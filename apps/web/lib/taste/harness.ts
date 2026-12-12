import "server-only";
/**
 * Taste harness v2: Claude learns a brand's visual grammar from its images, directs every
 * generation (prompt + references) and judges the results (scores, defects, one revision).
 *
 *   learn   synthesizeGrammar   images by role, positives and counter-examples → TasteGrammar
 *   direct  planPrompt          request + grammar + candidate references → prompt, chosen refs
 *   judge   critique            grammar + references + outputs → scores, defects, revised prompt
 *
 * Everything here is optional: without the Claude provider (or with TASTE_HARNESS=off) the
 * callers keep the heuristic profile, the assembled prompt and the embedding brand match.
 */
import sharp from "sharp";
import type { Critique, StoredTasteGrammar, TasteGrammar } from "@atelier/shared";
import { serviceDb } from "../db";
import { env } from "../env";
import { loadAssetBytes, type AssetRow } from "../assets";
import { llmProvider, type ClaudeImage, type ExampleRole, type LabelledImage } from "../providers/llm";
import type { BrandKitInput, WeightClass } from "./aggregate";
import type { DimensionKey, TasteDimensions } from "./model";

const MAX_POSITIVES = 24;
const MAX_NEGATIVES = 8;

/** The harness runs only when Claude can do the work and the image provider is a real model. */
export function harnessActive(imageProviderName: string): boolean {
  const llm = llmProvider();
  return env().TASTE_HARNESS === "on" && llm.name === "anthropic" && imageProviderName !== "local" && Boolean(llm.critiqueOutputs);
}

/** Downscale for Claude: long side ≤ maxSide, JPEG. A 640px image costs about 550 input tokens. */
export async function toClaudeImage(buffer: Buffer, maxSide = 640): Promise<ClaudeImage> {
  const out = await sharp(buffer).rotate().resize(maxSide, maxSide, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 82 }).toBuffer();
  return { data: out.toString("base64"), media_type: "image/jpeg" };
}

export async function loadClaudeImages(ids: string[], maxSide = 640): Promise<Map<string, ClaudeImage>> {
  const out = new Map<string, ClaudeImage>();
  if (!ids.length) return out;
  const rows = await serviceDb()<Pick<AssetRow, "id" | "storage_path" | "hotlink_url" | "mime">[]>`
    select id, storage_path, hotlink_url, mime from assets where id = any(${ids}::uuid[]) and status = 'active'`;
  for (const r of rows) {
    try {
      out.set(r.id, await toClaudeImage((await loadAssetBytes(r)).buffer, maxSide));
    } catch (e) {
      console.warn(`[harness] skipping image ${r.id}:`, e instanceof Error ? e.message : e);
    }
  }
  return out;
}

/**
 * The profile as the compact text Claude reads when directing and judging.
 * When the version has dimensions, their rules are the source of truth (people edit and lock them
 * on the Brand page); the grammar supplies what dimensions do not cover.
 */
export function grammarText(t: { style_brief: string; grammar?: TasteGrammar | StoredTasteGrammar | null; palette?: { hex: string; role: string }[]; dimensions?: TasteDimensions | null } | null): string {
  if (!t) return "No brand profile yet: keep the image clean, well lit and uncluttered.";
  const g = t.grammar;
  const d = t.dimensions ?? null;
  const rules = (k: DimensionKey) => d?.[k].rules ?? [];
  const palette = t.palette?.length ? `Palette: ${t.palette.map((p) => `${p.hex} (${p.role})`).join(", ")}.` : "";
  const extra = [
    rules("color").length ? `Colour rules: ${rules("color").join("; ")}` : "",
    rules("typography").length ? `Typography (only if the request asks for text): ${rules("typography").join("; ")}` : "",
    rules("emotion").length ? `Emotion: ${rules("emotion").join("; ")}` : "",
  ];
  if (!g) {
    return [
      `Style: ${t.style_brief}`,
      palette,
      rules("lighting").length ? `Light: ${rules("lighting").join("; ")}` : "",
      rules("composition").length ? `Composition: ${rules("composition").join("; ")}` : "",
      rules("texture").length ? `Materials and finish: ${rules("texture").join("; ")}` : "",
      ...extra,
    ].filter(Boolean).join("\n");
  }
  const light = d ? rules("lighting") : g.lighting_rules;
  const composition = d ? rules("composition") : g.composition_rules;
  const materials = d ? rules("texture") : g.materials;
  return [
    `Essence: ${g.essence}`,
    `Style: ${t.style_brief}`, // the stored brief wins: people can edit it on the Brand page
    `Palette use: ${g.palette_usage}`,
    palette,
    light.length ? `Light: ${light.join("; ")}` : "",
    composition.length ? `Composition: ${composition.join("; ")}` : "",
    materials.length ? `Materials and finish: ${materials.join("; ")}` : "",
    `Signature moves: ${g.signature_moves.join("; ")}`,
    g.motifs.length ? `Motifs (only when the request invites them): ${g.motifs.map((m) => `${m.motif} (${m.use_when})`).join("; ")}` : "",
    ...extra,
    `Never: ${g.never.join("; ")}`,
  ].filter(Boolean).join("\n");
}

interface SourceRow {
  id: string;
  origin: string;
  is_brand_owned: boolean;
  is_past_work: boolean;
  is_product_photo: boolean;
  caption: string | null;
  rating: "approved" | "rejected" | "favorite" | null;
  reason: string | null;
}

/** Pick the examples Claude sees: brand work first, then approved outputs, then inspiration; never-examples and rejections as counter-examples. */
export function pickExamples(rows: SourceRow[], never: Set<string>, preferred: string[]) {
  const rank = new Map(preferred.map((id, i) => [id, i]));
  const byRank = (a: SourceRow, b: SourceRow) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999);
  const generated = (r: SourceRow) => r.origin === "generated" || r.origin === "edited";
  const negatives = rows.filter((r) => never.has(r.id) || r.rating === "rejected").sort(byRank);
  const neg = new Set(negatives.map((r) => r.id));
  const ok = rows.filter((r) => !neg.has(r.id));
  const brand = ok.filter((r) => !generated(r) && (r.is_brand_owned || r.is_past_work || r.is_product_photo)).sort(byRank);
  const approved = ok.filter((r) => generated(r) && (r.rating === "approved" || r.rating === "favorite")).sort(byRank);
  const inspiration = ok.filter((r) => !generated(r) && !(r.is_brand_owned || r.is_past_work || r.is_product_photo)).sort(byRank);
  const positives = [...brand.slice(0, 16), ...approved.slice(0, 4)];
  positives.push(...inspiration.slice(0, MAX_POSITIVES - positives.length));
  const role = (r: SourceRow): ExampleRole =>
    never.has(r.id) ? "never example"
      : r.rating === "rejected" ? (generated(r) ? "rejected generation" : "never example")
        : generated(r) ? "approved generation"
          : r.is_product_photo ? "product" : r.is_past_work ? "past work" : r.is_brand_owned ? "brand-owned" : "inspiration";
  return {
    positives: positives.slice(0, MAX_POSITIVES).map((r) => ({ row: r, role: role(r) })),
    negatives: negatives.slice(0, MAX_NEGATIVES).map((r) => ({ row: r, role: role(r) })),
  };
}

/**
 * learn: the brand's visual grammar from its images. Null when Claude is unavailable or there is too little to see.
 * `sources` are the images that feed this rebuild with the class the signal ledger gave them
 * (lib/taste/rebuild.ts); without it every image in the workspace is considered, as before tracks existed.
 */
export async function synthesizeGrammar(
  workspaceId: string,
  kit: BrandKitInput,
  agg: { palette: { hex: string; role: string; weight: number }[]; mood: { term: string }[]; lighting: { term: string }[]; composition: { term: string }[]; referenceIds: string[] },
  opts: { sources?: { id: string; weightClass: WeightClass }[]; trackId?: string | null; useNeverExamples?: boolean } = {},
): Promise<StoredTasteGrammar | null> {
  const llm = llmProvider();
  if (env().TASTE_HARNESS !== "on" || !llm.synthesizeTaste) return null;
  const sql = serviceDb();
  const [nev] = opts.useNeverExamples === false ? [] : await sql<{ ids: string[] }[]>`select never_example_asset_ids as ids from brand_kits where workspace_id = ${workspaceId}`;
  let rows: SourceRow[];
  if (opts.sources) {
    const cls = new Map(opts.sources.map((x) => [x.id, x.weightClass]));
    const base = await sql<Omit<SourceRow, "rating" | "reason">[]>`
      select a.id, a.origin, a.is_brand_owned, a.is_past_work, a.is_product_photo, coalesce(a.caption, a.analysis->>'caption') as caption
      from assets a
      where a.workspace_id = ${workspaceId} and a.status = 'active' and not a.is_logo and a.id = any(${[...cls.keys()]}::uuid[])`;
    const reasons = opts.trackId
      ? await sql<{ asset_id: string; note: string }[]>`
          select distinct on (asset_id) asset_id, note from taste_signals
          where track_id = ${opts.trackId} and kind = 'reject' and note is not null and asset_id = any(${[...cls.keys()]}::uuid[])
          order by asset_id, created_at desc`
      : [];
    const why = new Map(reasons.map((r) => [r.asset_id, r.note]));
    rows = base.map((r) => {
      const c = cls.get(r.id);
      return { ...r, rating: c === "rejected" ? "rejected" : c === "approved" ? "approved" : null, reason: why.get(r.id) ?? null };
    });
  } else {
    rows = await sql<SourceRow[]>`
      select a.id, a.origin, a.is_brand_owned, a.is_past_work, a.is_product_photo, coalesce(a.caption, a.analysis->>'caption') as caption,
        f.rating, f.reason
      from assets a
      left join lateral (select rating, reason from taste_feedback where asset_id = a.id order by created_at desc limit 1) f on true
      where a.workspace_id = ${workspaceId} and a.status = 'active' and not a.is_logo`;
  }
  const { positives, negatives } = pickExamples(rows, new Set(nev?.ids ?? []), agg.referenceIds);
  if (positives.length < 3) return null;
  const images = await loadClaudeImages([...positives, ...negatives].map((p) => p.row.id));
  const label = (p: { row: SourceRow; role: ExampleRole }): LabelledImage | null => {
    const image = images.get(p.row.id);
    return image ? { role: p.role, caption: p.row.caption, note: p.row.reason, image } : null;
  };
  const pos = positives.map(label).filter((x): x is LabelledImage => Boolean(x));
  const neg = negatives.map(label).filter((x): x is LabelledImage => Boolean(x));
  if (pos.length < 3) return null;
  try {
    const grammar = await llm.synthesizeTaste(
      {
        brandName: kit.brand_name ?? "",
        industry: kit.industry ?? "",
        kit: { colors: kit.colors.map((c) => c.hex), fonts: kit.fonts.map((f) => f.family), doList: kit.do_list, dontList: kit.dont_list },
        stats: {
          palette: agg.palette,
          mood: agg.mood.map((m) => m.term).slice(0, 8),
          lighting: agg.lighting.map((m) => m.term).slice(0, 4),
          composition: agg.composition.map((m) => m.term).slice(0, 4),
        },
        positives: pos,
        negatives: neg,
      },
      workspaceId,
    );
    return { ...grammar, model: llm.model, images_seen: pos.length + neg.length, built_at: new Date().toISOString() };
  } catch (e) {
    console.warn(`[harness] synthesis failed for ${workspaceId}, keeping the heuristic profile:`, e instanceof Error ? e.message : e);
    return null;
  }
}

/** judge, then decide: for each slot keep whichever of the old and the regenerated image scored higher. */
export function mergeRefinement<T>(
  first: { item: T; review: Critique["outputs"][number] }[],
  flagged: number[],
  second: { item: T; review: Critique["outputs"][number] }[],
): { item: T; review: Critique["outputs"][number]; refined: boolean }[] {
  const out = first.map((f) => ({ ...f, refined: false }));
  flagged.forEach((slot, j) => {
    const candidate = second[j];
    if (candidate && candidate.review.score > out[slot]!.review.score) out[slot] = { ...candidate, refined: true };
  });
  return out;
}

/** Which outputs need another try: below the threshold, or carrying any defect. */
export function flaggedSlots(reviews: Critique["outputs"], threshold = env().BRAND_MATCH_THRESHOLD): number[] {
  return reviews.flatMap((r, i) => (r.score < threshold * 100 || r.defects.length > 0 ? [i] : []));
}

/** direct: Claude writes the image-model prompt and picks the references. Null on any failure (the assembled prompt stands). */
export async function planPrompt(opts: {
  workspaceId: string;
  userPrompt: string;
  mode: "generate" | "references" | "variation";
  width: number;
  height: number;
  ratio: string;
  imageModel: string;
  taste: { style_brief: string; negative_brief: string; grammar: StoredTasteGrammar | null; palette: { hex: string; role: string }[]; dimensions?: TasteDimensions | null } | null;
  candidateIds: string[];
  userSelectedIds: string[];
}): Promise<{ prompt: string; referenceIds: string[]; avoid: string; rationale: string } | null> {
  const llm = llmProvider();
  if (!llm.compileImagePrompt) return null;
  try {
    const ids = [...new Set(opts.candidateIds)].slice(0, 14);
    const [images, captions] = await Promise.all([
      loadClaudeImages(ids, 384),
      serviceDb()<{ id: string; caption: string | null }[]>`select id, coalesce(caption, analysis->>'caption') as caption from assets where id = any(${ids}::uuid[])`,
    ]);
    const cap = new Map(captions.map((c) => [c.id, c.caption]));
    const user = new Set(opts.userSelectedIds);
    const plan = await llm.compileImagePrompt(
      {
        userPrompt: opts.userPrompt,
        mode: opts.mode,
        format: { width: opts.width, height: opts.height, ratio: opts.ratio },
        brand: grammarText(opts.taste),
        negativeBrief: opts.taste?.negative_brief ?? "",
        candidates: ids.flatMap((id) => {
          const image = images.get(id);
          return image ? [{ id, caption: cap.get(id) ?? null, userSelected: user.has(id), image }] : [];
        }),
        maxRefs: Math.max(6, user.size),
        imageModel: opts.imageModel,
      },
      opts.workspaceId,
    );
    return { prompt: plan.prompt, referenceIds: plan.reference_ids, avoid: plan.avoid, rationale: plan.rationale };
  } catch (e) {
    console.warn(`[harness] prompt plan failed, using the assembled prompt:`, e instanceof Error ? e.message : e);
    return null;
  }
}

/** judge: Claude scores a set of outputs against the brand. Null on any failure (the embedding match stands). */
export async function reviewOutputs(
  outputs: Buffer[],
  ctx: { workspaceId: string; userPrompt: string; prompt: string; brand: string; negativeBrief: string; references: ClaudeImage[] },
): Promise<Critique | null> {
  const llm = llmProvider();
  if (!llm.critiqueOutputs || outputs.length === 0) return null;
  try {
    const images = await Promise.all(outputs.map((b) => toClaudeImage(b, 640)));
    return await llm.critiqueOutputs(
      { userPrompt: ctx.userPrompt, prompt: ctx.prompt, brand: ctx.brand, negativeBrief: ctx.negativeBrief, references: ctx.references, outputs: images },
      ctx.workspaceId,
    );
  } catch (e) {
    console.warn(`[harness] review failed, using the embedding brand match:`, e instanceof Error ? e.message : e);
    return null;
  }
}
