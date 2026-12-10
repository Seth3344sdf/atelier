import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { assertBoardQuota } from "@/lib/plan-limits";
import { instantiateTemplate } from "@/lib/templates";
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
  /** Start from a template board (CC0 / opt-in showcase gallery). Copies layout and images (see lib/templates). */
  template_id: uuid.nullish(),
});

export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, createSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  if (body.template_id) {
    const out = await instantiateTemplate({ userId: user.id, workspaceId: body.workspace_id, templateId: body.template_id, name: body.name });
    return NextResponse.json({ id: out.boardId, copied: out.copied, skipped: out.skipped }, { status: 201 });
  }
  await assertBoardQuota(body.workspace_id);
  const board = await asUser(user.id, async (tx) => {
    const [b] = await tx<{ id: string }[]>`
      insert into boards (workspace_id, name, description, is_moodboard, created_by)
      values (${body.workspace_id}, ${body.name}, ${body.description ?? null}, ${body.is_moodboard}, ${user.id})
      returning id`;
    return b!;
  });
  return NextResponse.json({ id: board.id }, { status: 201 });
});
