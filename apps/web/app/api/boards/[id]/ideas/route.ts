import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam, badRequest, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { getBoard } from "@/lib/boards";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { boardBrief, boardDuplicates, boardGaps, boardIdentity, describeBoard, organiseBoard } from "@/lib/board/ideas";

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

const schema = z.object({ kind: z.enum(["describe", "organise", "gaps", "duplicates", "brief", "identity"]) });

/** One board idea. Every answer carries `source` ("claude" | "local") so a basic result is labelled as such. */
export const POST = route<Ctx>(async (req, { params }) => {
  const body = await parseBody(req, schema);
  // Reading the board's duplicates and gaps changes nothing; the rest writes to the board.
  const { user, id } = await access(params, body.kind === "duplicates" || body.kind === "gaps" ? "viewer" : "editor");
  switch (body.kind) {
    case "describe": return NextResponse.json(await describeBoard(user.id, id));
    case "organise": return NextResponse.json(await organiseBoard(user.id, id));
    case "gaps": return NextResponse.json(await boardGaps(user.id, id));
    case "duplicates": return NextResponse.json({ ...(await boardDuplicates(user.id, id)), source: "local" });
    case "brief": return NextResponse.json(await boardBrief(user.id, id));
    case "identity": return NextResponse.json(await boardIdentity(user.id, id));
    default: throw badRequest("Unknown idea");
  }
});
