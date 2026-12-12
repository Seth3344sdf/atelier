import "server-only";
/**
 * Claiming a quiz result: after signing in, the anonymous session becomes the account's and seeds
 * a personal taste profile (a personal taste track) in the person's workspace.
 *
 *   claimSession({ sessionId, userId })
 *
 * What it writes, once per session:
 *  - a personal track for the person (reused when they already have one) and a new version of it
 *    built from the result (source `seed`);
 *  - one signal per learning answer through recordSignal: `quiz_pick` for the chosen image,
 *    `quiz_reject` for the other (both for "neither"; nothing for a skip);
 *  - one prediction per HELD-OUT answer through recordPrediction / resolvePrediction (context
 *    `quiz_pair`), so the accuracy figure for the track only counts comparisons the model never
 *    learned from. Held-out answers are not written as signals.
 * Every answer stays in quiz_answers either way, so nothing is lost by claiming later.
 */
import { serviceDb } from "../db";
import { badRequest, notFound } from "../http";
import { listWorkspaces } from "../workspace";
import { createTrack, listTracks } from "../taste/tracks";
import { recordSignal } from "../taste/signals";
import { recordPrediction, resolvePrediction } from "../taste/accuracy";
import type { TasteTrack } from "../taste/model";
import { loadHistory, sessionById } from "./sessions";
import { seedFromResult } from "./seed";

export const PERSONAL_TRACK_NAME = "My taste";

/** The person's personal track in a workspace, created when they have none. */
export async function personalTrack(userId: string, workspaceId: string, create = true): Promise<TasteTrack | null> {
  const tracks = await listTracks(userId, workspaceId);
  const mine = tracks.find((t) => t.kind === "personal" && t.owner_user_id === userId);
  if (mine || !create) return mine ?? null;
  const taken = new Set(tracks.map((t) => t.name.toLowerCase()));
  const name = taken.has(PERSONAL_TRACK_NAME.toLowerCase()) ? `${PERSONAL_TRACK_NAME} (quiz)` : PERSONAL_TRACK_NAME;
  return createTrack({ workspaceId, userId, kind: "personal", name });
}

export async function claimSession(input: { sessionId: string; userId: string; workspaceId?: string | null }): Promise<{ workspaceId: string; workspaceSlug: string; trackId: string; already: boolean }> {
  const sql = serviceDb();
  const session = await sessionById(input.sessionId);
  if (!session) throw notFound("Result not found");
  if (session.status !== "complete" || !session.result) throw badRequest("Finish the quiz first");
  if (session.user_id && session.user_id !== input.userId) throw notFound("Result not found");
  const workspaces = (await listWorkspaces(input.userId)).filter((w) => w.role !== "viewer");
  if (session.claimed_at && session.workspace_id && session.track_id) {
    const ws = workspaces.find((w) => w.id === session.workspace_id);
    if (ws) return { workspaceId: ws.id, workspaceSlug: ws.slug, trackId: session.track_id, already: true };
  }
  const ws = (input.workspaceId && workspaces.find((w) => w.id === input.workspaceId)) || workspaces[0];
  if (!ws) throw badRequest("You need a workspace you can edit to keep this result");

  // One claim at a time per session: a double click must not write the signals twice.
  const [lock] = await sql<{ id: string }[]>`
    update quiz_sessions set user_id = ${input.userId}, claimed_at = now(), workspace_id = ${ws.id}
    where id = ${session.id} and claimed_at is null and (user_id is null or user_id = ${input.userId}) returning id`;
  if (!lock) {
    const again = await sessionById(session.id);
    if (again?.user_id === input.userId && again.track_id) return { workspaceId: ws.id, workspaceSlug: ws.slug, trackId: again.track_id, already: true };
    throw badRequest("This result is already being saved. Try again in a moment.");
  }
  try {
    const track = (await personalTrack(input.userId, ws.id))!;
    const seed = seedFromResult(session.result);
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`taste:${track.id}`}))`;
      const [v] = await tx<{ n: number }[]>`select coalesce(max(version), 0)::int + 1 as n from taste_profiles where track_id = ${track.id}`;
      await tx`update taste_profiles set track_active = false where track_id = ${track.id} and track_active`;
      await tx`
        insert into taste_profiles (workspace_id, track_id, version, track_active, source, palette, composition, typography, mood, subjects, lighting,
          style_brief, negative_brief, reference_asset_ids, source_asset_count, created_by, dimensions, change_note)
        values (${ws.id}, ${track.id}, ${v!.n}, true, 'seed', ${tx.json(seed.palette as never)}, ${tx.json(seed.composition as never)},
          ${tx.json(seed.typography as never)}, ${tx.json(seed.mood as never)}, '[]'::jsonb, ${tx.json(seed.lighting as never)},
          ${seed.style_brief}, ${seed.negative_brief}, '{}', 0, ${input.userId}, ${tx.json(seed.dimensions as never)}, ${seed.change_note})`;
    });
    const history = await loadHistory(session.id);
    for (const h of history) {
      if (!h.choice || h.choice === "skip") continue;
      const meta = { session: session.id, index: h.idx, pair: [h.left, h.right] };
      if (h.holdout) {
        if (h.choice === "neither") continue;
        const subjectId = `${session.id}:${h.idx}`;
        await recordPrediction({ workspaceId: ws.id, trackId: track.id, userId: input.userId, context: "quiz_pair", subjectId, candidates: [h.left, h.right], predictedId: h.predicted === "left" ? h.left : h.right, meta: { holdout: true, confidence: h.confidence } });
        await resolvePrediction({ workspaceId: ws.id, context: "quiz_pair", subjectId, chosenId: h.choice === "left" ? h.left : h.right, userId: input.userId });
        continue;
      }
      const picked = h.choice === "left" ? h.left : h.choice === "right" ? h.right : null;
      for (const image of [h.left, h.right]) {
        await recordSignal({ workspaceId: ws.id, trackId: track.id, userId: input.userId, kind: image === picked ? "quiz_pick" : "quiz_reject", source: "quiz", meta: { ...meta, image } });
      }
    }
    await sql`update quiz_sessions set track_id = ${track.id} where id = ${session.id}`;
    return { workspaceId: ws.id, workspaceSlug: ws.slug, trackId: track.id, already: false };
  } catch (e) {
    // Leave the session claimable again; signals already written are tied to this session id in meta.
    await sql`delete from taste_signals where workspace_id = ${ws.id} and source = 'quiz' and meta->>'session' = ${session.id}`;
    await sql`update quiz_sessions set claimed_at = null, workspace_id = null where id = ${session.id} and track_id is null`;
    throw e;
  }
}
