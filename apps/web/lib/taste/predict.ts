import "server-only";
/**
 * Predicting which draft someone will pick (A22), and keeping the record honest.
 *
 *   predictDraftPick({ workspaceId, generationId, userId?, claude? })
 *        ranks a generation's drafts by predicted pick and stores the prediction ONCE per generation
 *        (context `draft_pick`): the model version, the profile version, the candidates, the
 *        predicted choice, the confidence, and what brand match alone would have guessed.
 *        Later calls return the stored prediction; it is never recomputed after the fact.
 *
 *        How the guess is made, in order:
 *          1. the pairwise preference model fitted on this person's past picks on the profile
 *             (or everyone's, when they have too few);
 *          2. with `claude: true` and Claude available, Claude looks at the drafts and the
 *             profile's rules and names a pick; it replaces the model's pick only when the model
 *             is less sure than CLAUDE_OVERRIDE_BELOW;
 *          3. with no model at all: the highest brand match (model version `brand-match-0`).
 *
 *   The prediction is resolved by `resolvePrediction` when the person approves or favourites a
 *   draft (app/api/taste/feedback). Because the model is only ever fitted on signals that already
 *   exist, the pick it is scored on is held out by construction.
 */
import { z } from "zod";
import { serviceDb } from "../db";
import { claudeJsonOr, claudeReady, imageBlock, textBlock, type ClaudeBlock } from "../ai/claude";
import { env } from "../env";
import { recordPrediction } from "./accuracy";
import { loadImages, modelFor, tasteFor } from "./advanced-data";
import { grammarText, loadClaudeImages } from "./harness";
import { BASELINE_VERSION, predictByBrandMatch, predictChoice, scoreImage, type ChoicePrediction } from "./preference-model";
import { getTrack } from "./tracks";

export const DRAFT_PICK = "draft_pick";
/** Claude's pick replaces the model's only when the model gives its own pick less than this probability. */
export const CLAUDE_OVERRIDE_BELOW = 0.45;

export interface DraftPrediction {
  generation_id: string;
  track_id: string;
  predicted_id: string;
  /** 0 to 1; equals chance (1 / drafts) when there is no model yet. */
  confidence: number | null;
  model_version: string;
  /** "model" | "claude" | "brand_match": what decided the pick. */
  decided_by: "model" | "claude" | "brand_match";
  ranked: { id: string; probability: number | null }[];
  /** One line on why, from the model's largest contribution or Claude's reason. */
  reason: string | null;
  baseline_id: string | null;
  chosen_id: string | null;
  correct: boolean | null;
  created_at: Date | string;
  resolved_at: Date | string | null;
}

interface StoredRow {
  track_id: string; predicted_id: string; confidence: number | null; model_version: string | null; candidates: string[];
  meta: { ranked?: DraftPrediction["ranked"]; decided_by?: DraftPrediction["decided_by"]; reason?: string | null } | null;
  baseline_id: string | null; chosen_id: string | null; correct: boolean | null; created_at: Date; resolved_at: Date | null;
}

function fromRow(generationId: string, r: StoredRow): DraftPrediction {
  return {
    generation_id: generationId, track_id: r.track_id, predicted_id: r.predicted_id, confidence: r.confidence,
    model_version: r.model_version ?? BASELINE_VERSION, decided_by: r.meta?.decided_by ?? "brand_match",
    ranked: r.meta?.ranked ?? r.candidates.map((id) => ({ id, probability: null })), reason: r.meta?.reason ?? null,
    baseline_id: r.baseline_id, chosen_id: r.chosen_id, correct: r.correct, created_at: r.created_at, resolved_at: r.resolved_at,
  };
}

const COLS = "track_id, predicted_id, confidence, model_version, candidates, meta, baseline_id, chosen_id, correct, created_at, resolved_at";

export async function storedDraftPrediction(workspaceId: string, generationId: string): Promise<DraftPrediction | null> {
  const rows = await serviceDb().unsafe<StoredRow[]>(
    `select ${COLS} from taste_predictions where workspace_id = $1 and context = '${DRAFT_PICK}' and subject_id = $2`, [workspaceId, generationId]);
  return rows[0] ? fromRow(generationId, rows[0]) : null;
}

const claudePickSchema = z.object({ pick: z.number().int().min(1).max(12), reason: z.string().max(1200) });

export async function predictDraftPick(input: { workspaceId: string; generationId: string; userId?: string | null; claude?: boolean }): Promise<DraftPrediction | null> {
  const existing = await storedDraftPrediction(input.workspaceId, input.generationId);
  if (existing) return existing;
  const sql = serviceDb();
  const [g] = await sql<{ id: string; user_id: string | null; output_asset_ids: string[]; taste_profile_id: string | null; track_id: string | null; version: number | null }[]>`
    select g.id, g.user_id, g.output_asset_ids, g.taste_profile_id, p.track_id, p.version
    from generations g left join taste_profiles p on p.id = g.taste_profile_id
    where g.id = ${input.generationId} and g.workspace_id = ${input.workspaceId} and g.status = 'done'`;
  if (!g || !g.track_id || (g.output_asset_ids ?? []).length < 2) return null;
  // A pick that already happened cannot be predicted any more.
  const [rated] = await sql<{ n: number }[]>`
    select count(*)::int as n from taste_feedback where workspace_id = ${input.workspaceId} and asset_id = any(${g.output_asset_ids}::uuid[]) and rating <> 'rejected'`;
  if ((rated?.n ?? 0) > 0) return null;
  const track = await getTrack(g.track_id);
  if (!track || track.workspace_id !== input.workspaceId) return null;
  const images = await loadImages(input.workspaceId, g.output_asset_ids);
  const candidates = g.output_asset_ids.flatMap((id) => (images.get(id) ? [images.get(id)!] : []));
  if (candidates.length < 2) return null;

  const baseline = predictByBrandMatch(candidates)!;
  const who = input.userId ?? g.user_id;
  const fitted = await modelFor(track, who);
  const active = await tasteFor(input.workspaceId, track);
  const ctx = { palette: active?.profile.palette ?? [] };
  let prediction: ChoicePrediction = fitted.model ? predictChoice(fitted.model, candidates, ctx)! : baseline;
  let decidedBy: DraftPrediction["decided_by"] = fitted.model ? "model" : "brand_match";
  let modelVersion = fitted.model ? fitted.label! : BASELINE_VERSION;
  let reason: string | null = null;
  if (fitted.model) {
    const top = scoreImage(fitted.model, images.get(prediction.predictedId)!, ctx).contributions.find((c) => c.contribution > 0);
    reason = top ? `Past picks lean toward ${top.label} (${fitted.model.trainPairs} comparisons, ${fitted.scope === "person" ? "yours" : "everyone's on this profile"}).` : null;
  } else {
    reason = "No pick history yet: this is the draft closest to the profile.";
  }

  if (input.claude && claudeReady() && active && prediction.confidence < CLAUDE_OVERRIDE_BELOW) {
    const pics = await loadClaudeImages(candidates.map((c) => c.id), 512);
    const order = candidates.filter((c) => pics.has(c.id));
    if (order.length === candidates.length) {
      const content: ClaudeBlock[] = [textBlock(`The taste profile:\n${grammarText({ style_brief: active.profile.style_brief, grammar: active.profile.grammar, palette: active.profile.palette, dimensions: active.taste.dimensions })}\n\nThe drafts follow, numbered in order.`)];
      order.forEach((c, i) => content.push(textBlock(`Draft ${i + 1}:`), imageBlock(pics.get(c.id)!)));
      content.push(textBlock("Which one draft will the owner of this profile most likely approve? Answer with its number and one short reason (under 40 words) tied to the profile's rules."));
      const { value, source } = await claudeJsonOr(
        {
          operation: "taste_pick", workspaceId: input.workspaceId, effort: "low", maxTokens: 300, timeoutMs: 45_000,
          system: "You predict which of several image drafts the owner of a taste profile will choose. Judge only by the profile's rules, palette and avoid list. Be decisive.",
          content,
          jsonSchema: { type: "object", additionalProperties: false, required: ["pick", "reason"], properties: { pick: { type: "integer" }, reason: { type: "string" } } },
          zod: claudePickSchema,
        },
        () => null,
      );
      const picked = source === "claude" && value ? order[value.pick - 1] : undefined;
      if (picked && value) {
        prediction = { ...prediction, predictedId: picked.id };
        decidedBy = "claude";
        modelVersion = `${modelVersion}+${env().ANTHROPIC_MODEL}`;
        reason = value.reason.trim().slice(0, 280);
      }
    }
  }

  await recordPrediction({
    workspaceId: input.workspaceId, trackId: track.id, userId: who, context: DRAFT_PICK, subjectId: g.id,
    candidates: candidates.map((c) => c.id), predictedId: prediction.predictedId,
    modelVersion, profileId: g.taste_profile_id, profileVersion: g.version,
    // Claude names a pick without a probability, so none is recorded for it.
    confidence: decidedBy === "claude" ? null : prediction.confidence, holdout: true, baselineId: baseline.predictedId,
    meta: { decided_by: decidedBy, reason, ranked: prediction.ranked.map((r) => ({ id: r.id, probability: decidedBy === "model" ? r.probability : null })), scope: fitted.scope },
  });
  return storedDraftPrediction(input.workspaceId, g.id);
}
