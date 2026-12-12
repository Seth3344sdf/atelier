import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { getBoard } from "@/lib/boards";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { addComment, commentSchema, deleteComment, listSocial, resolveComment } from "@/lib/board/social";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** The board, if the caller may see it (Row Level Security) and holds at least `min` in its workspace. */
async function access(params: Ctx["params"], min: "viewer" | "editor") {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const { board } = await getBoard(user.id, id);
  if (board.deleted_at) throw notFound("This board is in the bin");
  const { role } = await assertWorkspace(user, board.workspace_id, min);
  await rateLimit("default", user.id);
  return { user, id, board, role };
}

export const GET = route<Ctx>(async (_req, { params }) => {
  const { user, id, board } = await access(params, "viewer");
  return NextResponse.json(await listSocial(user.id, id, board.workspace_id));
});

/** Any member who can see the board may comment (viewers too). */
export const POST = route<Ctx>(async (req, { params }) => {
  const body = await parseBody(req, commentSchema);
  const { user, id, board } = await access(params, "viewer");
  return NextResponse.json(await addComment(user.id, id, board.workspace_id, body), { status: 201 });
});

const patch = z.object({ comment_id: z.string().uuid(), resolved: z.boolean() });
export const PATCH = route<Ctx>(async (req, { params }) => {
  const body = await parseBody(req, patch);
  const { user, id } = await access(params, "viewer");
  await resolveComment(user.id, id, body.comment_id, body.resolved);
  return NextResponse.json({ ok: true });
});

export const DELETE = route<Ctx>(async (req, { params }) => {
  const { user, id } = await access(params, "viewer");
  const commentId = uuidParam(new URL(req.url).searchParams.get("comment_id") ?? undefined);
  await deleteComment(user.id, id, commentId);
  return NextResponse.json({ ok: true });
});
