import "server-only";
/**
 * Prediction accuracy (table `taste_predictions`): how often the app guessed what someone would pick.
 *
 *   recordPrediction(input)        store a guess before the person chooses; one per (context, subject)
 *   resolvePrediction(input)       store what they chose; the first choice counts, later ones are ignored
 *   predictionAccuracy(wsId, trackId?, tx?)   "Predicted your pick N of M times (X%, plus or minus Y)"
 *                                  with a Wilson interval, or "Not enough picks yet (n)" below
 *                                  MIN_RESOLVED_PREDICTIONS resolved predictions
 *
 * Usage:
 *
 *   // when the options are shown (drafts ranked by brand match, a quiz pair, ...)
 *   await recordPrediction({ workspaceId, trackId, context: "draft_rank", subjectId: generationId,
 *     candidates: outputIds, predictedId: outputIds[0] });
 *   // when the person picks one
 *   await resolvePrediction({ workspaceId, context: "draft_rank", subjectId: generationId, chosenId, userId });
 *
 * Contexts in use: `draft_rank` (brand match alone; subject = generation id, candidates = output asset ids),
 * `draft_pick` (the preference model on the same drafts, lib/taste/predict.ts), `quiz_pair` (held-out quiz pairs).
 * Rows are written by the server only (no insert policy for users), so the figures cannot be invented.
 */
import { serviceDb, type TxSql } from "../db";
import { MIN_RESOLVED_PREDICTIONS, accuracySummary, type AccuracySummary } from "./weights";
import { resolveTrack } from "./tracks";

export { MIN_RESOLVED_PREDICTIONS, wilsonInterval, accuracySummary } from "./weights";
export type { AccuracySummary } from "./weights";

export interface PredictionInput {
  workspaceId: string;
  /** Defaults to the workspace's default brand track. */
  trackId?: string | null;
  /** Who the prediction is about, when known. */
  userId?: string | null;
  /** Lower-case name of the situation, e.g. "draft_rank", "quiz_pair". */
  context: string;
  /** What was being chosen between: a generation id, a quiz question id, ... */
  subjectId: string;
  candidates: string[];
  predictedId: string;
  meta?: Record<string, unknown>;
  /** What made the guess, e.g. "pairwise-logit-1". Defaults by context. */
  modelVersion?: string | null;
  /** The profile version the guess was made against. */
  profileId?: string | null;
  profileVersion?: number | null;
  /** 0 to 1: the probability given to the predicted option. */
  confidence?: number | null;
  /**
   * True when the answer can never have been used to fit whatever made the guess. Only held-out
   * predictions count for accuracy. Defaults to true for `draft_rank` and for `meta.holdout === true`.
   */
  holdout?: boolean;
  /** What the simple baseline would have guessed (for "better than brand match alone?"). */
  baselineId?: string | null;
}

/** Returns the prediction id, or null when there is nothing to predict (fewer than two options) or one already exists. */
export async function recordPrediction(input: PredictionInput): Promise<string | null> {
  const candidates = [...new Set(input.candidates)];
  if (candidates.length < 2 || !candidates.includes(input.predictedId)) return null;
  const track = await resolveTrack(input.workspaceId, input.trackId);
  const sql = serviceDb();
  const holdout = input.holdout ?? (input.context === "draft_rank" || input.meta?.holdout === true);
  const metaConfidence = typeof input.meta?.confidence === "number" ? input.meta.confidence : null;
  const confidence = input.confidence ?? metaConfidence;
  const rows = await sql<{ id: string }[]>`
    insert into taste_predictions (workspace_id, track_id, user_id, context, subject_id, candidates, predicted_id, meta,
      model_version, profile_id, profile_version, confidence, holdout, baseline_id)
    values (${input.workspaceId}, ${track.id}, ${input.userId ?? null}, ${input.context}, ${input.subjectId}, ${sql.json(candidates as never)},
      ${input.predictedId}, ${sql.json((input.meta ?? {}) as never)},
      ${input.modelVersion ?? (input.context === "draft_rank" ? "brand-match-0" : input.context === "quiz_pair" ? "quiz-axes-1" : null)},
      ${input.profileId ?? null}, ${input.profileVersion ?? null},
      ${confidence === null || confidence === undefined ? null : Math.max(0, Math.min(1, confidence))}, ${holdout},
      ${input.baselineId && candidates.includes(input.baselineId) ? input.baselineId : null})
    on conflict (workspace_id, context, subject_id) do nothing
    returning id`;
  return rows[0]?.id ?? null;
}

/** Returns whether the guess was right, or null when there was no open prediction for this choice. */
export async function resolvePrediction(input: { workspaceId: string; context: string; subjectId: string; chosenId: string; userId?: string | null }): Promise<{ correct: boolean } | null> {
  const rows = await serviceDb()<{ correct: boolean }[]>`
    update taste_predictions
       set chosen_id = ${input.chosenId}, correct = (predicted_id = ${input.chosenId}), resolved_at = now(),
           baseline_correct = case when baseline_id is null then null else baseline_id = ${input.chosenId} end,
           user_id = coalesce(user_id, ${input.userId ?? null})
     where workspace_id = ${input.workspaceId} and context = ${input.context} and subject_id = ${input.subjectId}
       and chosen_id is null and jsonb_exists(candidates, ${input.chosenId})
    returning correct`;
  return rows[0] ? { correct: rows[0].correct } : null;
}

/**
 * Accuracy for one track (the default brand track when none is given). Pass `tx` to read through Row Level Security.
 *
 * Only held-out predictions count (the answer was never used to fit what made the guess). When the
 * preference model (`draft_pick`) and brand match alone (`draft_rank`) both guessed the same set of
 * drafts, the set is counted once, for the model; brand match is reported as the baseline.
 */
export async function predictionAccuracy(workspaceId: string, trackId?: string | null, tx?: TxSql | null): Promise<AccuracySummary> {
  const id = trackId ?? (await resolveTrack(workspaceId, null)).id;
  const q = tx ?? serviceDb();
  const rows = await q<{ correct: boolean | null; resolved: boolean; n: number; model_version: string | null; baseline_correct: boolean | null }[]>`
    select p.correct, p.chosen_id is not null as resolved, greatest(jsonb_array_length(p.candidates), 1)::int as n, p.model_version, p.baseline_correct
    from taste_predictions p
    where p.workspace_id = ${workspaceId} and p.track_id = ${id} and p.holdout
      and not (p.context = 'draft_rank' and exists (
        select 1 from taste_predictions m where m.workspace_id = p.workspace_id and m.context = 'draft_pick' and m.subject_id = p.subject_id))
    order by p.resolved_at nulls last, p.created_at`;
  const done = rows.filter((r) => r.resolved);
  const tally = (xs: typeof done) => ({ resolved: xs.length, correct: xs.filter((r) => r.correct).length });
  const summary = accuracySummary({ ...tally(done), pending: rows.length - done.length, chance: done.length ? done.reduce((a, r) => a + 1 / r.n, 0) / done.length : null });
  const withBaseline = done.filter((r) => r.baseline_correct !== null);
  const half = Math.floor(done.length / 2);
  const models = new Map<string, { resolved: number; correct: number }>();
  for (const r of done) {
    const m = models.get(r.model_version ?? "unknown") ?? { resolved: 0, correct: 0 };
    m.resolved++;
    if (r.correct) m.correct++;
    models.set(r.model_version ?? "unknown", m);
  }
  return {
    ...summary,
    baseline: withBaseline.length ? { resolved: withBaseline.length, correct: withBaseline.filter((r) => r.baseline_correct).length } : null,
    trend: done.length >= 2 * MIN_RESOLVED_PREDICTIONS ? { earlier: tally(done.slice(0, half)), recent: tally(done.slice(half)) } : null,
    models: [...models].map(([model_version, v]) => ({ model_version, ...v })),
  };
}
