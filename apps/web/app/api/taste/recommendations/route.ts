import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { recommend, recommendationFeedback } from "@/lib/taste/insights";
import { query, tasteContext } from "../_shared";

export const runtime = "nodejs";

/** Library images ranked for a profile (and, with `board_id`, for a board), each with its component scores and a reason. */
export const GET = route(async (req) => {
  const q = query(req);
  const { user, workspaceId, track } = await tasteContext(q, "viewer");
  const boardId = q.p.get("board_id");
  if (boardId && !uuid.safeParse(boardId).success) throw badRequest("board_id is not valid");
  const limit = Math.max(1, Math.min(24, Number(q.p.get("limit")) || 12));
  return NextResponse.json({ track: { id: track.id, name: track.name }, ...(await recommend({ userId: user.id, workspaceId, track, boardId, limit })) });
});

const schema = z.object({ workspace_id: uuid, track_id: uuid.optional(), action: z.enum(["seen", "dislike", "like"]), asset_ids: z.array(uuid).min(1).max(24) });

/** Record that recommendations were shown (a passive view), or an explicit "more like this" / "not for me". */
export const POST = route(async (req) => {
  const body = await parseBody(req, schema);
  const { user, workspaceId, track } = await tasteContext({ workspaceId: body.workspace_id, trackId: body.track_id }, "editor");
  const recorded = await recommendationFeedback({ userId: user.id, workspaceId, track, action: body.action, assetIds: body.asset_ids });
  return NextResponse.json({ recorded, paused: track.learning_paused });
});
