import { NextResponse } from "next/server";
import { route, badRequest, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { verifyAsset } from "@/lib/editor/protect";

export const runtime = "nodejs";

/** Re-check that a version's protected pixels are identical to the protected layers. The editor calls this before export. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json(await verifyAsset(workspaceId, uuidParam(p.get("asset_id") ?? undefined)));
});
