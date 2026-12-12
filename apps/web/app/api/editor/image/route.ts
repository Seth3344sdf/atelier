import { NextResponse } from "next/server";
import { route, badRequest, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { editorState } from "@/lib/editor/versions";

export const runtime = "nodejs";

/** Everything the editor shows for one image: its versions, the thread kept with it and its protected layers. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  const assetId = uuidParam(p.get("asset_id") ?? undefined);
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json(await editorState(user.id, workspaceId, assetId));
});
