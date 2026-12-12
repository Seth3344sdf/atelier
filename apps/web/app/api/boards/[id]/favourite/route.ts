import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { getBoard } from "@/lib/boards";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { setFavourite } from "@/lib/board/manage";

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

const schema = z.object({ on: z.boolean() });
export const PUT = route<Ctx>(async (req, { params }) => {
  const body = await parseBody(req, schema);
  const { user, id } = await access(params, "viewer");
  await setFavourite(user.id, id, body.on);
  return NextResponse.json({ ok: true });
});
