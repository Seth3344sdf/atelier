import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { privateModelStatus, requestPrivateModel } from "@/lib/agency/private-model";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json(await privateModelStatus(user.id, workspaceId));
});

/** Record an "ask about a private model" request. Nothing is trained. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, z.object({ workspace_id: z.string().uuid(), note: z.string().trim().max(1000).optional() }));
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("invite", user.id);
  return NextResponse.json(await requestPrivateModel(user.id, body.workspace_id, body.note), { status: 201 });
});
