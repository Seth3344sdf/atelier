import { NextResponse } from "next/server";
import { route, parseBody, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { getBoard } from "@/lib/boards";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { assistantRequestSchema, runAssistant } from "@/lib/board-assistant";

export const runtime = "nodejs";
export const maxDuration = 300;
type Ctx = { params: Promise<{ id: string }> };

/** One assistant turn: Claude reads the board and the message, runs tools, returns edits for the canvas. */
export const POST = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, assistantRequestSchema);
  const { board } = await getBoard(user.id, id);
  await assertWorkspace(user, board.workspace_id, "editor");
  await rateLimit("default", user.id);
  const result = await runAssistant({ userId: user.id, workspaceId: board.workspace_id, boardId: id, request: body });
  return NextResponse.json(result);
});
