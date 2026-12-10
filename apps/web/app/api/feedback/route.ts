import { NextResponse } from "next/server";
import { feedbackSchema } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser } from "@/lib/db";
import { maybeQueueTasteRebuild } from "@/lib/processing";

export const runtime = "nodejs";

/**
 * Approve / reject / favourite a generated (or any) image. Feeds the taste
 * loop: approved generations join the profile at weight 1.5, rejected ones
 * become "avoid" patterns. A rebuild is queued when the thresholds are met.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, feedbackSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await asUser(user.id, async (tx) => {
    const [a] = await tx<{ id: string; generation_id: string | null }[]>`select id, generation_id from assets where id = ${body.asset_id} and workspace_id = ${body.workspace_id}`;
    if (!a) throw badRequest("Image not found in this workspace");
    await tx`insert into taste_feedback (workspace_id, generation_id, asset_id, user_id, rating, reason)
      values (${body.workspace_id}, ${body.generation_id ?? a.generation_id}, ${body.asset_id}, ${user.id}, ${body.rating}, ${body.reason ?? null})`;
  });
  const queued = await maybeQueueTasteRebuild(body.workspace_id, "feedback");
  return NextResponse.json({ ok: true, rebuild_queued: queued });
});
