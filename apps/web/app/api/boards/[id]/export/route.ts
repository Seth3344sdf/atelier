import { NextResponse } from "next/server";
import { route, uuidParam, badRequest, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { getBoard } from "@/lib/boards";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { exportBoardPng, exportBoardZip } from "@/lib/board/manage";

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
export const maxDuration = 120;

/** GET ?format=png|zip — the layout as a picture, or the images that may leave the workspace with their credits. */
export const GET = route<Ctx>(async (req, { params }) => {
  const { user, id } = await access(params, "viewer");
  await rateLimit("export", user.id);
  const format = new URL(req.url).searchParams.get("format");
  if (format !== "png" && format !== "zip") throw badRequest("format must be png or zip");
  const out = format === "png" ? await exportBoardPng(user.id, id) : await exportBoardZip(user.id, id);
  const left = "placeholders" in out ? out.placeholders : out.left_out;
  return new NextResponse(new Uint8Array(out.buffer), {
    headers: {
      "Content-Type": format === "png" ? "image/png" : "application/zip",
      "Content-Disposition": `attachment; filename="${out.filename}"`,
      "Cache-Control": "no-store",
      "X-Atelier-Left-Out": String(left),
    },
  });
});
