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
 * Contexts in use: `draft_rank` (subject = generation id, candidates = output asset ids).
 * Rows are written by the server only (no insert policy for users), so the figures cannot be invented.
 */
import { serviceDb, type TxSql } from "../db";
import { accuracySummary, type AccuracySummary } from "./weights";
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
}

/** Returns the prediction id, or null when there is nothing to predict (fewer than two options) or one already exists. */
export async function recordPrediction(input: PredictionInput): Promise<string | null> {
  const candidates = [...new Set(input.candidates)];
  if (candidates.length < 2 || !candidates.includes(input.predictedId)) return null;
  const track = await resolveTrack(input.workspaceId, input.trackId);
  const sql = serviceDb();
  const rows = await sql<{ id: string }[]>`
    insert into taste_predictions (workspace_id, track_id, user_id, context, subject_id, candidates, predicted_id, meta)
    values (${input.workspaceId}, ${track.id}, ${input.userId ?? null}, ${input.context}, ${input.subjectId}, ${sql.json(candidates as never)},
      ${input.predictedId}, ${sql.json((input.meta ?? {}) as never)})
    on conflict (workspace_id, context, subject_id) do nothing
    returning id`;
  return rows[0]?.id ?? null;
}

/** Returns whether the guess was right, or null when there was no open prediction for this choice. */
export async function resolvePrediction(input: { workspaceId: string; context: string; subjectId: string; chosenId: string; userId?: string | null }): Promise<{ correct: boolean } | null> {
  const rows = await serviceDb()<{ correct: boolean }[]>`
    update taste_predictions
       set chosen_id = ${input.chosenId}, correct = (predicted_id = ${input.chosenId}), resolved_at = now(),
           user_id = coalesce(user_id, ${input.userId ?? null})
     where workspace_id = ${input.workspaceId} and context = ${input.context} and subject_id = ${input.subjectId}
       and chosen_id is null and jsonb_exists(candidates, ${input.chosenId})
    returning correct`;
  return rows[0] ? { correct: rows[0].correct } : null;
}

/** Accuracy for one track (the default brand track when none is given). Pass `tx` to read through Row Level Security. */
export async function predictionAccuracy(workspaceId: string, trackId?: string | null, tx?: TxSql | null): Promise<AccuracySummary> {
  const id = trackId ?? (await resolveTrack(workspaceId, null)).id;
  const q = tx ?? serviceDb();
  const [r] = await q<{ resolved: number; correct: number; pending: number; chance: number | null }[]>`
    select count(*) filter (where chosen_id is not null)::int as resolved,
      count(*) filter (where correct)::int as correct,
      count(*) filter (where chosen_id is null)::int as pending,
      avg(1.0 / greatest(jsonb_array_length(candidates), 1)) filter (where chosen_id is not null)::float8 as chance
    from taste_predictions where workspace_id = ${workspaceId} and track_id = ${id}`;
  return accuracySummary({ resolved: r?.resolved ?? 0, correct: r?.correct ?? 0, pending: r?.pending ?? 0, chance: r?.chance ?? null });
}
