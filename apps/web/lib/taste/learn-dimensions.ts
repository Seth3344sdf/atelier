import "server-only";
/**
 * Learning the six dimensions of a taste profile version.
 *
 *   learnDimensions(input)   Claude reads the brand grammar, a few images with lettering and the
 *                            regions people marked (each crop labelled with like / dislike and the
 *                            aspects ticked) and writes colour, lighting, composition, typography,
 *                            texture and emotion. Without Claude (no key, TASTE_HARNESS=off, a
 *                            failed call) the local derivation is returned with `source: "local"`.
 *   loadRegionsForTrack(trackId)   the region signals of a track, newest first
 *   cropRegion(buffer, box)        the pixels inside a region box
 *
 * Locked rules are passed to Claude as fixed; the caller still runs applyLocks afterwards, which
 * is what guarantees them.
 */
import sharp from "sharp";
import { z } from "zod";
import { serviceDb } from "../db";
import { env } from "../env";
import { loadAssetBytes, type AssetRow } from "../assets";
import { claudeJsonOr, imageBlock, textBlock, type ClaudeBlock } from "../ai/claude";
import { loadClaudeImages, toClaudeImage } from "./harness";
import { withRegionCounts } from "./dimensions";
import {
  ASPECT_DIMENSION, DIMENSIONS, MAX_RULE_LENGTH, typographyDetailSchema,
  type DimensionKey, type RegionAspect, type RegionBox, type TasteDimensions,
} from "./model";

export interface TrackRegion {
  id: string;
  asset_id: string;
  kind: "region_like" | "region_dislike";
  region: RegionBox;
  aspects: RegionAspect[];
  note: string | null;
}

/** At most this many region crops and lettering images go to Claude per rebuild. */
export const MAX_REGION_CROPS = 8;
const MAX_LETTERING = 4;

export async function loadRegionsForTrack(trackId: string, limit = 40): Promise<TrackRegion[]> {
  return serviceDb()<TrackRegion[]>`
    select s.id, s.asset_id, s.kind, s.region, s.aspects, s.note
    from taste_signals s join assets a on a.id = s.asset_id and a.status = 'active'
    where s.track_id = ${trackId} and s.kind in ('region_like','region_dislike')
    order by s.created_at desc limit ${limit}`;
}

export const regionDimensions = (r: Pick<TrackRegion, "aspects">): DimensionKey[] => [...new Set(r.aspects.map((a) => ASPECT_DIMENSION[a]).filter(Boolean))];

/** The pixels inside a box given as fractions of the image. */
export async function cropRegion(buffer: Buffer, box: RegionBox): Promise<Buffer> {
  const upright = await sharp(buffer).rotate().toBuffer();
  const meta = await sharp(upright).metadata();
  const W = meta.width ?? 1;
  const H = meta.height ?? 1;
  const left = Math.min(W - 1, Math.max(0, Math.round(box.x * W)));
  const top = Math.min(H - 1, Math.max(0, Math.round(box.y * H)));
  const width = Math.max(1, Math.min(W - left, Math.round(box.w * W)));
  const height = Math.max(1, Math.min(H - top, Math.round(box.h * H)));
  return sharp(upright).extract({ left, top, width, height }).toBuffer();
}

const ruleList = z.array(z.string().trim().min(3).max(MAX_RULE_LENGTH)).max(6);
const dim = z.object({ summary: z.string().max(400), rules: ruleList });
const answerSchema = z.object({
  color: dim, lighting: dim, composition: dim, texture: dim, emotion: dim,
  typography: dim.extend({ detail: typographyDetailSchema }),
});

const strings = { type: "array", items: { type: "string" } };
const dimJson = { type: "object", additionalProperties: false, required: ["summary", "rules"], properties: { summary: { type: "string" }, rules: strings } };
const nullable = { type: ["string", "null"] };
const ANSWER_JSON = {
  type: "object",
  additionalProperties: false,
  required: ["color", "lighting", "composition", "typography", "texture", "emotion"],
  properties: {
    color: dimJson, lighting: dimJson, composition: dimJson, texture: dimJson, emotion: dimJson,
    typography: {
      type: "object", additionalProperties: false, required: ["summary", "rules", "detail"],
      properties: {
        summary: { type: "string" }, rules: strings,
        detail: {
          type: "object", additionalProperties: false, required: ["classification", "weight", "letter_case", "pairing", "placement"],
          properties: { classification: nullable, weight: nullable, letter_case: nullable, pairing: nullable, placement: nullable },
        },
      },
    },
  },
};

export const DIMENSIONS_SYSTEM = `You are an art director writing down one brand's (or one person's) visual taste as six short rule sets: colour, lighting, composition, typography, texture, emotion.

You are given what is already known (a draft of each dimension), images, and details people marked on images with what they liked or disliked about them.

For each dimension write:
- summary: one plain sentence, at most 30 words.
- rules: 2 to 5 rules, each one imperative sentence a designer or an image model can follow, specific to this taste, at most 25 words. No brand names. No hedging.

Typography also has detail: classification (for example "high-contrast serif"), weight, letter_case, pairing (which faces go together), placement (how type sits on images). Base it only on lettering you can see in the images and on the brand fonts given. Use null for anything you cannot see; do not guess.
Texture is about materials, surface and finish. Emotion is how the work should feel to the viewer.

Marked details are strong evidence. A liked detail tagged "light" should shape the lighting rules; a disliked one becomes something to avoid in that dimension. If a note is given, respect it.
Rules listed as FIXED were set by the team: include each one word for word in its dimension and do not write a rule that contradicts it.
Keep what is right in the draft; sharpen what is vague; say nothing you cannot support from the material.`;

export interface LearnDimensionsInput {
  workspaceId: string;
  /** The local derivation: the fallback, and the draft Claude starts from. */
  base: TasteDimensions;
  /** The profile as text (grammarText) for context. */
  brandText: string;
  fonts: string[];
  /** Images that showed lettering in analysis, and a few references otherwise. */
  letteringAssetIds: string[];
  referenceAssetIds: string[];
  regions: TrackRegion[];
  /** Locked rules by dimension. */
  fixed: { dimension: DimensionKey; text: string }[];
}

export async function learnDimensions(input: LearnDimensionsInput): Promise<TasteDimensions> {
  const local = (): TasteDimensions => ({
    ...withRegionCounts(input.base, input.regions.map((r) => ({ kind: r.kind, dimensions: regionDimensions(r) }))),
    source: "local",
    built_at: new Date().toISOString(),
  });
  if (env().TASTE_HARNESS !== "on" || env().llmProvider !== "anthropic") return local();

  let content: ClaudeBlock[];
  try {
    content = await buildContent(input);
  } catch (e) {
    console.warn("[taste] could not prepare images for the dimensions, using the local rules:", e instanceof Error ? e.message : e);
    return local();
  }
  const { value, source } = await claudeJsonOr(
    { operation: "taste_dimensions", workspaceId: input.workspaceId, system: DIMENSIONS_SYSTEM, content, jsonSchema: ANSWER_JSON, zod: answerSchema, effort: "medium", maxTokens: 3000, timeoutMs: 120_000 },
    () => null,
  );
  if (source === "local" || !value) return local();
  return { ...value, source: "claude", built_at: new Date().toISOString() };
}

async function buildContent(input: LearnDimensionsInput): Promise<ClaudeBlock[]> {
  const blocks: ClaudeBlock[] = [];
  const draft = Object.fromEntries(DIMENSIONS.map((d) => [d, { summary: input.base[d].summary, rules: input.base[d].rules }]));
  blocks.push(textBlock([
    "WHAT IS KNOWN",
    input.brandText,
    input.fonts.length ? `Brand fonts: ${input.fonts.join(", ")}.` : "Brand fonts: none set.",
    "",
    "DRAFT OF THE SIX DIMENSIONS (from image analysis)",
    JSON.stringify(draft),
    input.fixed.length ? `\nFIXED RULES (keep word for word)\n${input.fixed.map((f) => `- ${f.dimension}: ${f.text}`).join("\n")}` : "",
  ].filter((x) => x !== "").join("\n")));

  const lettering = input.letteringAssetIds.slice(0, MAX_LETTERING);
  const fill = input.referenceAssetIds.filter((id) => !lettering.includes(id)).slice(0, Math.max(0, MAX_LETTERING - lettering.length));
  const images = await loadClaudeImages([...lettering, ...fill], 512);
  for (const id of [...lettering, ...fill]) {
    const image = images.get(id);
    if (!image) continue;
    blocks.push(textBlock(lettering.includes(id) ? "Image with lettering:" : "Reference image:"));
    blocks.push(imageBlock(image));
  }

  const regions = input.regions.slice(0, MAX_REGION_CROPS);
  if (regions.length) {
    const ids = [...new Set(regions.map((r) => r.asset_id))];
    const rows = await serviceDb()<Pick<AssetRow, "id" | "storage_path" | "hotlink_url" | "mime">[]>`
      select id, storage_path, hotlink_url, mime from assets where id = any(${ids}::uuid[]) and status = 'active'`;
    const bytes = new Map<string, Buffer>();
    for (const r of rows) {
      try {
        bytes.set(r.id, (await loadAssetBytes(r)).buffer);
      } catch (e) {
        console.warn(`[taste] skipping region image ${r.id}:`, e instanceof Error ? e.message : e);
      }
    }
    for (const r of regions) {
      const buf = bytes.get(r.asset_id);
      if (!buf) continue;
      const crop = await toClaudeImage(await cropRegion(buf, r.region), 512);
      const aspects = r.aspects.length ? r.aspects.join(", ") : "not said";
      blocks.push(textBlock(`${r.kind === "region_like" ? "LIKED detail" : "DISLIKED detail"} (what about it: ${aspects})${r.note ? `. Note: ${r.note}` : ""}:`));
      blocks.push(imageBlock(crop));
    }
  }
  blocks.push(textBlock("Write the six dimensions."));
  return blocks;
}
