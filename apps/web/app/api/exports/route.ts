import { NextResponse } from "next/server";
import { route, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { readExports } from "@/lib/export-pipeline";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json({ exports: await readExports(user.id, { workspaceId, limit: 50 }) });
});
