import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { deleteRule, rulePatchSchema, updateRule } from "@/lib/agency/rules";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Change a rule's level, wording or tolerance, or confirm a suggested rule (`confirm: true`) so it can bind. */
export const PATCH = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, rulePatchSchema.extend({ workspace_id: z.string().uuid() }));
  await assertWorkspace(user, body.workspace_id, "editor");
  const { workspace_id, ...patch } = body;
  return NextResponse.json({ rule: await updateRule(user.id, workspace_id, id, patch) });
});

export const DELETE = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "editor");
  await deleteRule(user.id, workspaceId, id);
  return NextResponse.json({ ok: true });
});
