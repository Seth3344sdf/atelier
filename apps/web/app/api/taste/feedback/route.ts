import { NextResponse } from "next/server";
import { feedbackSchema } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser, serviceDb } from "@/lib/db";
import { maybeQueueTasteRebuild } from "@/lib/processing";
import { resolvePrediction } from "@/lib/taste/accuracy";
import { rebuildTaste } from "@/lib/taste/rebuild";
import { DRAFT_PICK, predictDraftPick } from "@/lib/taste/predict";

export const runtime = "nodejs";

/**
 * Approve / reject / favourite an image (the rating buttons on generated drafts).
 *
 * The rating is written to `taste_feedback`; a database trigger copies it into the signal ledger
 * for the taste profile the image was generated with. A first positive pick among a generation's
 * drafts also resolves the app's prediction for that generation (prediction accuracy).
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, feedbackSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  // The preference model's guess for this set of drafts must exist before the pick is written.
  // Usually it does already (the drafts were shown with it); when not, it is made now, from a
  // model that has by construction not seen this rating. Never blocks the rating.
  if (body.rating !== "rejected") {
    const [a] = await serviceDb()<{ generation_id: string | null }[]>`select generation_id from assets where id = ${body.asset_id} and workspace_id = ${body.workspace_id}`;
    const gen = body.generation_id ?? a?.generation_id;
    if (gen) await predictDraftPick({ workspaceId: body.workspace_id, generationId: gen, userId: user.id }).catch((e: unknown) => console.warn("[taste] draft pick prediction skipped:", e instanceof Error ? e.message : e));
  }
  const generationId = await asUser(user.id, async (tx) => {
    const [a] = await tx<{ id: string; generation_id: string | null }[]>`select id, generation_id from assets where id = ${body.asset_id} and workspace_id = ${body.workspace_id}`;
    if (!a) throw badRequest("Image not found in this workspace");
    const gen = body.generation_id ?? a.generation_id;
    await tx`insert into taste_feedback (workspace_id, generation_id, asset_id, user_id, rating, reason)
      values (${body.workspace_id}, ${gen}, ${body.asset_id}, ${user.id}, ${body.rating}, ${body.reason ?? null})`;
    return gen;
  });

  let prediction: { correct: boolean } | null = null;
  if (generationId && body.rating !== "rejected") {
    // Brand match alone (`draft_rank`) and the preference model (`draft_pick`) each guessed; both are settled by this pick.
    const baseline = await resolvePrediction({ workspaceId: body.workspace_id, context: "draft_rank", subjectId: generationId, chosenId: body.asset_id, userId: user.id });
    const model = await resolvePrediction({ workspaceId: body.workspace_id, context: DRAFT_PICK, subjectId: generationId, chosenId: body.asset_id, userId: user.id });
    prediction = model ?? baseline;
  }

  // The default brand profile rebuilds through the job queue; any other profile rebuilds itself
  // here when it is due (it only reads its own handful of signals).
  const [t] = await serviceDb()<{ id: string; is_default: boolean }[]>`
    select k.id, k.is_default from taste_tracks k
    where k.id = public.taste_track_for_feedback(${body.workspace_id}::uuid, ${generationId}::uuid, ${body.asset_id}::uuid, ${user.id}::uuid)`;
  let queued = false;
  if (!t || t.is_default) queued = await maybeQueueTasteRebuild(body.workspace_id, "feedback");
  else void rebuildTaste(body.workspace_id, { trackId: t.id, reason: "feedback" }).catch((e: unknown) => console.warn("[taste] profile rebuild failed:", e instanceof Error ? e.message : e));
  return NextResponse.json({ ok: true, rebuild_queued: queued, prediction });
});
