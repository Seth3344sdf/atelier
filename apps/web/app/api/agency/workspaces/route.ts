import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { clientInfo, createClientWorkspace, groupWorkspaces, listMyWorkspaces, newClientSchema, updateClientSettings, clientPatchSchema } from "@/lib/agency/clients";

export const runtime = "nodejs";

/** The caller's workspaces grouped for the switcher. With ?workspace_id=, also that workspace's agency / client details. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  const grouped = groupWorkspaces(await listMyWorkspaces(user.id));
  if (!workspaceId) return NextResponse.json(grouped);
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json({ ...grouped, ...(await clientInfo(user.id, workspaceId)) });
});

/** "New client workspace" from an agency workspace. Owners and administrators. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, newClientSchema.extend({ workspace_id: z.string().uuid() }));
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("invite", user.id);
  return NextResponse.json(await createClientWorkspace(user.id, body.workspace_id, body), { status: 201 });
});

/** Client name, presentation accent colour, or marking / unmarking this workspace as a client of an agency. */
export const PATCH = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, clientPatchSchema.extend({ workspace_id: z.string().uuid() }));
  await assertWorkspace(user, body.workspace_id, "editor");
  const { workspace_id, ...patch } = body;
  await updateClientSettings(user.id, workspace_id, patch);
  return NextResponse.json({ ok: true });
});
