import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam, forbidden, notFound, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { asUser } from "@/lib/db";
import { boardSaveSchema, getBoard, saveBoard } from "@/lib/boards";
import { assertWorkspace } from "@/lib/workspace";
import { TEMPLATE_CATEGORIES } from "@/lib/templates";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const data = await getBoard(user.id, id);
  if (data.board.deleted_at) throw notFound("This board is in the bin. Restore it from Boards to open it.");
  const { role } = await assertWorkspace(user, data.board.workspace_id, "viewer");
  return NextResponse.json({ ...data, role });
});

/** Autosave: snapshot + mirrored items. */
export const PUT = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, boardSaveSchema);
  const { board } = await getBoard(user.id, id);
  await assertWorkspace(user, board.workspace_id, "editor");
  const { revision } = await saveBoard(user.id, id, body);
  return NextResponse.json({ ok: true, saved_at: new Date().toISOString(), revision });
});

const patchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(500).nullish(),
  is_moodboard: z.boolean().optional(),
  /** Owner only. Public in the gallery only while the workspace opts in to the showcase. */
  is_template: z.boolean().optional(),
  template_category: z.enum(TEMPLATE_CATEGORIES).nullish(),
  /** Only the board's creator (or the workspace owner, to open a board up) changes who can see it. */
  visibility: z.enum(["workspace", "private"]).optional(),
  view_mode: z.enum(["canvas", "grid"]).optional(),
  folder_id: z.string().uuid().nullable().optional(),
  cover_asset_id: z.string().uuid().nullable().optional(),
  archived: z.boolean().optional(),
  /** Bring a board back from the bin. */
  restore: z.literal(true).optional(),
});

export const PATCH = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, patchSchema);
  const { board } = await getBoard(user.id, id);
  await assertWorkspace(user, board.workspace_id, body.is_template !== undefined || body.template_category !== undefined ? "owner" : "editor");
  if (body.visibility !== undefined && body.visibility !== board.visibility) {
    if (board.created_by !== user.id) throw forbidden("Only the person who made this board can change who sees it");
    if (body.visibility === "private" && board.is_template) throw badRequest("A template board cannot be private");
  }
  if (body.is_template && board.visibility === "private") throw badRequest("Share this board with the workspace before making it a template");
  await asUser(user.id, async (tx) => {
    if (body.visibility !== undefined) await tx`update boards set visibility = ${body.visibility} where id = ${id}`;
    if (body.view_mode !== undefined) await tx`update boards set view_mode = ${body.view_mode} where id = ${id}`;
    if (body.folder_id !== undefined) await tx`update boards set folder_id = (select f.id from board_folders f where f.id = ${body.folder_id} and f.workspace_id = ${board.workspace_id}) where id = ${id}`;
    if (body.cover_asset_id !== undefined) await tx`update boards set cover_asset_id = (select i.asset_id from board_items i where i.board_id = ${id} and i.asset_id = ${body.cover_asset_id} limit 1) where id = ${id}`;
    if (body.archived !== undefined) await tx`update boards set archived_at = ${body.archived ? new Date() : null} where id = ${id}`;
    if (body.restore) await tx`update boards set deleted_at = null where id = ${id}`;
    if (body.description !== undefined) await tx`update boards set description_source = ${body.description ? "manual" : null} where id = ${id}`;
    if (body.is_template !== undefined) await tx`update boards set is_template = ${body.is_template} where id = ${id}`;
    if (body.template_category !== undefined) await tx`update boards set template_category = ${body.template_category ?? null} where id = ${id}`;
    if (body.name !== undefined) await tx`update boards set name = ${body.name} where id = ${id}`;
    if (body.description !== undefined) await tx`update boards set description = ${body.description} where id = ${id}`;
    if (body.is_moodboard !== undefined) await tx`update boards set is_moodboard = ${body.is_moodboard} where id = ${id}`;
  });
  return NextResponse.json({ ok: true });
});

/** Moves the board to the bin. `?permanent=1` deletes a board that is already in the bin, for good. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const { board } = await getBoard(user.id, id);
  await assertWorkspace(user, board.workspace_id, "editor");
  const permanent = new URL(req.url).searchParams.get("permanent") === "1";
  if (permanent && !board.deleted_at) throw badRequest("Move the board to the bin first");
  await asUser(user.id, (tx) => (permanent ? tx`delete from boards where id = ${id}` : tx`update boards set deleted_at = now(), is_template = false where id = ${id}`));
  return NextResponse.json({ ok: true, permanent });
});
