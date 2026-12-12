import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { deleteComment, setCommentResolved } from "@/lib/reviews/feedback";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Resolve or reopen a thread. Editors only. */
export const PATCH = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, z.object({ workspace_id: z.string().uuid(), resolved: z.boolean() }));
  await assertWorkspace(user, body.workspace_id, "editor");
  await setCommentResolved(user.id, body.workspace_id, id, body.resolved);
  return NextResponse.json({ ok: true });
});

/** Delete a comment: its author, or an editor. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  await deleteComment(user.id, workspaceId, id);
  return NextResponse.json({ ok: true });
});
