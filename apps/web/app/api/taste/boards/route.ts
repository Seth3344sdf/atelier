import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { setBoardExcludedFromTaste } from "@/lib/boards";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

/** Keep a board out of taste learning, or let it back in. Takes effect at the next rebuild. */
export const PATCH = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, z.object({ workspace_id: uuid, board_id: uuid, exclude_from_taste: z.boolean() }));
  await assertWorkspace(user, body.workspace_id, "editor");
  const ok = await setBoardExcludedFromTaste(user.id, body.workspace_id, body.board_id, body.exclude_from_taste);
  if (!ok) throw notFound("Board not found");
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: body.exclude_from_taste ? "taste.board_exclude" : "taste.board_include", targetType: "board", targetId: body.board_id });
  return NextResponse.json({ ok: true, exclude_from_taste: body.exclude_from_taste });
});
