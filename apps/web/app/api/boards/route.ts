import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { assertBoardQuota } from "@/lib/plan-limits";
import { asUser } from "@/lib/db";
import { listBoards } from "@/lib/boards";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json({ boards: await listBoards(user.id, workspaceId) });
});

const createSchema = z.object({
  workspace_id: uuid,
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).nullish(),
  is_moodboard: z.boolean().default(false),
  /** Start from a template board (CC0 / opt-in showcase gallery). Copies layout + references. */
  template_id: uuid.nullish(),
});

export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, createSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await assertBoardQuota(body.workspace_id);
  const board = await asUser(user.id, async (tx) => {
    let snapshot: unknown = null;
    if (body.template_id) {
      const [t] = await tx<{ tldraw_snapshot: unknown }[]>`select tldraw_snapshot from boards where id = ${body.template_id} and is_template`;
      if (!t) throw badRequest("Template not found");
      snapshot = t.tldraw_snapshot;
    }
    const [b] = await tx<{ id: string }[]>`
      insert into boards (workspace_id, name, description, is_moodboard, created_by, tldraw_snapshot)
      values (${body.workspace_id}, ${body.name}, ${body.description ?? null}, ${body.is_moodboard}, ${user.id}, ${snapshot ? tx.json(snapshot as never) : null})
      returning id`;
    if (body.template_id) {
      // Template references are CC0/showcase assets from another workspace: re-link by placing them as pending items is not
      // possible across workspaces, so the template's image shapes are kept in the snapshot and resolved read-only via RLS.
      await tx`insert into board_items (board_id, shape_id, kind, asset_id, x, y, w, h, rotation, z, group_id, note)
        select ${b!.id}, shape_id, kind, asset_id, x, y, w, h, rotation, z, group_id, note from board_items where board_id = ${body.template_id}`;
    }
    return b!;
  });
  return NextResponse.json({ id: board.id }, { status: 201 });
});
