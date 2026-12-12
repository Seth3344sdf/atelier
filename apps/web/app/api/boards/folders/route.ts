import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, badRequest, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { createFolder, deleteFolder, folderSchema, listFolders, updateFolder } from "@/lib/board/manage";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json({ folders: await listFolders(user.id, workspaceId) });
});

export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, folderSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  return NextResponse.json(await createFolder(user.id, body), { status: 201 });
});

const patch = z.object({ workspace_id: z.string().uuid(), id: z.string().uuid(), name: z.string().trim().min(1).max(80).optional(), parent_id: z.string().uuid().nullable().optional() });
export const PATCH = route(async (req) => {
  const user = await apiUser();
  const { workspace_id, id, ...rest } = await parseBody(req, patch);
  await assertWorkspace(user, workspace_id, "editor");
  await updateFolder(user.id, workspace_id, id, rest);
  return NextResponse.json({ ok: true });
});

/** Boards inside the folder (and its sub-folders) move to the top level; nothing but the folders is deleted. */
export const DELETE = route(async (req) => {
  const user = await apiUser();
  const sp = new URL(req.url).searchParams;
  const workspaceId = uuidParam(sp.get("workspace_id") ?? undefined);
  await assertWorkspace(user, workspaceId, "editor");
  await deleteFolder(user.id, workspaceId, uuidParam(sp.get("id") ?? undefined));
  return NextResponse.json({ ok: true });
});
