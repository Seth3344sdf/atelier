import "server-only";
/**
 * "Check consistency": score a selection of images against the brand and explain each score.
 *
 * With Claude: one request reads the images beside the brand profile and the confirmed rules and
 * returns a score per image with palette, light, composition and finish, defects, reasons and what
 * to change. Without Claude (no key, or the call fails): the basic check measures palette distance
 * and similarity to the brand's reference images, and says the other three were not measured.
 * Either way the colour rules are measured from the pixels and decide the verdict (see
 * ./consistency-model). The result says which path answered: `source: "claude" | "local"`.
 */
import { z } from "zod";
import { CRITIQUE_DEFECTS } from "@atelier/shared";
import { asUser, serviceDb, parseVector } from "../db";
import { audit } from "../audit";
import { badRequest } from "../http";
import { claudeJsonOr, claudeReady, imageBlock, textBlock, type ClaudeBlock } from "../ai/claude";
import { activeTaste } from "../taste/repo";
import { grammarText, loadClaudeImages } from "../taste/harness";
import { colorRules, rulesText } from "./rules";
import { localCheck, mergeClaudeReview, summarize, type ImageCheck, type LocalContext, type LocalInput } from "./consistency-model";

export const MAX_CHECK_IMAGES = 12;

export const checkRequestSchema = z.object({
  workspace_id: z.string().uuid(),
  asset_ids: z.array(z.string().uuid()).min(1).max(MAX_CHECK_IMAGES),
  campaign_id: z.string().uuid().nullable().optional(),
});

const reviewSchema = z.object({
  images: z.array(z.object({
    index: z.number().int().min(1).max(MAX_CHECK_IMAGES),
    score: z.number().min(0).max(100),
    palette: z.number().min(0).max(100),
    light: z.number().min(0).max(100),
    composition: z.number().min(0).max(100),
    finish: z.number().min(0).max(100),
    defects: z.array(z.enum(CRITIQUE_DEFECTS)).max(7),
    reasons: z.array(z.string().min(1).max(240)).min(1).max(4),
    changes: z.array(z.string().min(1).max(240)).max(4),
  })).min(1).max(MAX_CHECK_IMAGES),
});

const num = { type: "number" };
const strings = { type: "array", items: { type: "string" } };
const REVIEW_JSON_SCHEMA = {
  type: "object", additionalProperties: false, required: ["images"],
  properties: {
    images: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["index", "score", "palette", "light", "composition", "finish", "defects", "reasons", "changes"],
        properties: {
          index: { type: "integer" }, score: num, palette: num, light: num, composition: num, finish: num,
          defects: { type: "array", items: { type: "string", enum: [...CRITIQUE_DEFECTS] } }, reasons: strings, changes: strings,
        },
      },
    },
  },
};

export interface ConsistencyResult {
  id: string;
  source: "claude" | "local";
  checks: ImageCheck[];
  summary: ReturnType<typeof summarize>;
  /** What the images were compared with, in words. */
  basis: string;
  created_at: string;
}

interface Row {
  id: string;
  palette: { hex: string; proportion: number }[] | null;
  embedding: string | null;
}

export async function runConsistencyCheck(userId: string, raw: unknown): Promise<ConsistencyResult> {
  const input = checkRequestSchema.parse(raw);
  const ws = input.workspace_id;
  const ids = [...new Set(input.asset_ids)];
  // Read through RLS: the caller must be able to see every image they ask about.
  const rows = await asUser(userId, (tx) => tx<Row[]>`
    select id, palette, embedding::text as embedding from assets where id = any(${ids}::uuid[]) and workspace_id = ${ws} and status = 'active'`);
  if (rows.length !== ids.length) throw badRequest("Some of those images are not in this workspace");
  const byId = new Map(rows.map((r) => [r.id, r]));
  const images: LocalInput[] = ids.map((id) => ({ asset_id: id, palette: byId.get(id)!.palette, embedding: parseVector(byId.get(id)!.embedding) }));

  const [taste, rules, written, kitRows] = await Promise.all([
    activeTaste(ws),
    colorRules(ws),
    rulesText(ws),
    serviceDb()<{ colors: { hex: string }[] }[]>`select colors from brand_kits where workspace_id = ${ws}`,
  ]);
  const kitColors = kitRows[0]?.colors ?? [];
  const ctx: LocalContext = {
    colorRules: rules,
    fallbackPalette: taste?.palette?.length ? taste.palette.map((p) => ({ hex: p.hex })) : kitColors,
    centroid: taste?.centroid ?? null,
  };
  const basisParts = [
    rules.length ? `${rules.length} confirmed colour rule${rules.length === 1 ? "" : "s"}` : null,
    taste ? `taste profile v${taste.version}` : null,
    !taste && kitColors.length ? "brand kit colours" : null,
  ].filter(Boolean);

  // Images are only loaded and sent when Claude is configured; a failure anywhere falls back to the basic check.
  let review: z.infer<typeof reviewSchema> | null = null;
  if (claudeReady()) {
    try {
      const content = await claudeContent(ids, grammarText(taste), written, taste?.negative_brief ?? "");
      const r = await claudeJsonOr(
        {
          operation: "consistency_check",
          workspaceId: ws,
          system:
            "You are a brand guardian reviewing images for one brand. Score each image from 0 to 100 for how well it fits the brand described below, " +
            "and separately for palette, light, composition and finish (craft: sharpness, artefacts, stray text). Give one to three short, concrete reasons that cite what is " +
            "visible in the image, and up to three specific changes that would bring it on brand (leave changes empty when it already fits). " +
            "Judge only against the brand profile and rules given; do not reward generic prettiness. Use the image numbers as given.",
          content,
          jsonSchema: REVIEW_JSON_SCHEMA,
          zod: reviewSchema,
          effort: "medium",
          maxTokens: 4000,
        },
        () => ({ images: [] }),
      );
      if (r.source === "claude" && r.value.images.length) review = r.value;
    } catch (e) {
      console.warn("[consistency] using the basic check:", e instanceof Error ? e.message : e);
    }
  }

  let checks: ImageCheck[];
  let answered: "claude" | "local" = "local";
  if (review) {
    const byIndex = new Map(review.images.map((r) => [r.index, r]));
    // An image Claude skipped falls back to the basic check rather than being dropped.
    checks = images.map((img, i) => (byIndex.has(i + 1) ? mergeClaudeReview(img, byIndex.get(i + 1)!, ctx) : localCheck(img, ctx)));
    answered = "claude";
  } else {
    checks = images.map((img) => localCheck(img, ctx));
  }

  const [saved] = await asUser(userId, (tx) => tx<{ id: string; created_at: Date }[]>`
    insert into consistency_checks (workspace_id, campaign_id, asset_ids, source, results, created_by)
    values (${ws}, ${input.campaign_id ?? null}, ${ids}, ${answered}, ${tx.json(checks as never)}, ${userId}) returning id, created_at`);
  const summary = summarize(checks);
  await audit({ workspaceId: ws, actorId: userId, action: "consistency.checked", targetType: "consistency_check", targetId: saved!.id, meta: { images: ids.length, source: answered, ...summary } });
  return {
    id: saved!.id, source: answered, checks, summary,
    basis: basisParts.length ? basisParts.join(", ") : "nothing yet: add brand colours or build the taste profile",
    created_at: saved!.created_at.toISOString(),
  };
}

async function claudeContent(ids: string[], brand: string, rules: string, negative: string): Promise<ClaudeBlock[]> {
  const loaded = await loadClaudeImages(ids, 640);
  if (loaded.size !== ids.length) throw new Error("some images could not be loaded for review");
  const blocks: ClaudeBlock[] = [
    textBlock(`BRAND PROFILE\n${brand}${negative ? `\n\nAVOID\n${negative}` : ""}${rules ? `\n\nBRAND RULES (confirmed by the team)\n${rules}` : ""}\n\nIMAGES TO REVIEW`),
  ];
  ids.forEach((id, i) => {
    blocks.push(textBlock(`Image ${i + 1}`));
    blocks.push(imageBlock(loaded.get(id)!));
  });
  return blocks;
}

/** The most recent check for a campaign, if any. */
export async function latestCheck(userId: string, workspaceId: string, campaignId: string): Promise<ConsistencyResult | null> {
  const [r] = await asUser(userId, (tx) => tx<{ id: string; source: "claude" | "local"; results: ImageCheck[]; created_at: Date }[]>`
    select id, source, results, created_at from consistency_checks where workspace_id = ${workspaceId} and campaign_id = ${campaignId} order by created_at desc limit 1`);
  if (!r) return null;
  return { id: r.id, source: r.source, checks: r.results, summary: summarize(r.results), basis: "", created_at: r.created_at.toISOString() };
}
