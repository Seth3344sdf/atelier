import { NextResponse } from "next/server";
import { route, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { loadIdeas } from "@/lib/editor/ideas-load";

export const runtime = "nodejs";

/** One-tap ideas for the prompt box, from the taste profile and recent work. Built locally: no AI call. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  const track = p.get("track");
  return NextResponse.json(await loadIdeas(user.id, workspaceId, track && /^[0-9a-f-]{36}$/i.test(track) ? track : null));
});
