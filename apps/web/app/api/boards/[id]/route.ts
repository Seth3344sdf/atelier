import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam } from "@/lib/http";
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
  await saveBoard(user.id, id, body);
  return NextResponse.json({ ok: true, saved_at: new Date().toISOString() });
});

const patchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(500).nullish(),
  is_moodboard: z.boolean().optional(),
  /** Owner only. Public in the gallery only while the workspace opts in to the showcase. */
  is_template: z.boolean().optional(),
  template_category: z.enum(TEMPLATE_CATEGORIES).nullish(),
});

export const PATCH = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, patchSchema);
  const { board } = await getBoard(user.id, id);
  await assertWorkspace(user, board.workspace_id, body.is_template !== undefined || body.template_category !== undefined ? "owner" : "editor");
  await asUser(user.id, async (tx) => {
    if (body.is_template !== undefined) await tx`update boards set is_template = ${body.is_template} where id = ${id}`;
    if (body.template_category !== undefined) await tx`update boards set template_category = ${body.template_category ?? null} where id = ${id}`;
    if (body.name !== undefined) await tx`update boards set name = ${body.name} where id = ${id}`;
    if (body.description !== undefined) await tx`update boards set description = ${body.description} where id = ${id}`;
    if (body.is_moodboard !== undefined) await tx`update boards set is_moodboard = ${body.is_moodboard} where id = ${id}`;
  });
  return NextResponse.json({ ok: true });
});

export const DELETE = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const { board } = await getBoard(user.id, id);
  await assertWorkspace(user, board.workspace_id, "editor");
  await asUser(user.id, (tx) => tx`delete from boards where id = ${id}`);
  return NextResponse.json({ ok: true });
});
