import { NextResponse } from "next/server";
import { route, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { gradePalette } from "@/lib/editor/edit";

export const runtime = "nodejs";

/** The palette a grade pulls toward (the taste profile's, else the brand kit's), for the instant preview. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  const track = p.get("track");
  return NextResponse.json({ palette: await gradePalette(workspaceId, track && /^[0-9a-f-]{36}$/i.test(track) ? track : null, user.id) });
});
