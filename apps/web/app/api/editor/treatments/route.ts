import { NextResponse } from "next/server";
import { route, parseBody, badRequest, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { deleteTreatment, listTreatments, saveTreatment, saveTreatmentSchema } from "@/lib/editor/treatments";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json({ treatments: await listTreatments(user.id, workspaceId) });
});

/** Save the steps that led to a version as a treatment. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, saveTreatmentSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  return NextResponse.json(await saveTreatment(user.id, body), { status: 201 });
});

export const DELETE = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "editor");
  await deleteTreatment(user.id, workspaceId, uuidParam(p.get("id") ?? undefined));
  return NextResponse.json({ ok: true });
});
