import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { addTeamComment, teamCommentSchema } from "@/lib/reviews/feedback";

export const runtime = "nodejs";

/** A team member comments on an image (optionally pinned to a point, optionally a reply). Any member may: viewers and reviewers included. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, teamCommentSchema);
  await assertWorkspace(user, body.workspace_id, "viewer");
  await rateLimit("default", user.id);
  return NextResponse.json({ comment: await addTeamComment(user.id, body) }, { status: 201 });
});
