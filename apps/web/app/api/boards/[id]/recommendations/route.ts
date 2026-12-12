import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { getBoard } from "@/lib/boards";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { boardContrast, boardRecommendations, dismissRecommendation } from "@/lib/board/discover";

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

/** GET ?mode=fit|contrast&stock=1 — images for this board from the library and, when asked, openly licensed stock. */
export const GET = route<Ctx>(async (req, { params }) => {
  const { user, id } = await access(params, "viewer");
  const sp = new URL(req.url).searchParams;
  const withStock = sp.get("stock") === "1";
  if (withStock) await rateLimit("stock", user.id);
  return NextResponse.json(sp.get("mode") === "contrast" ? await boardContrast(user.id, id, { withStock }) : await boardRecommendations(user.id, id, { withStock }));
});

const dismiss = z.object({ asset_id: z.string().uuid().optional(), external_key: z.string().min(1).max(200).optional() });

/** Dismiss a suggestion: it will not come back, and images very like it rank lower. */
export const POST = route<Ctx>(async (req, { params }) => {
  const body = await parseBody(req, dismiss);
  const { user, id } = await access(params, "editor");
  await dismissRecommendation(user.id, id, body);
  return NextResponse.json({ ok: true });
});
