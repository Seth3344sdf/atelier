import { NextResponse } from "next/server";
import { route, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { readGenerations } from "@/lib/generations-read";

export const runtime = "nodejs";

/** Recent generations for a workspace (Studio history), optionally for one campaign. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  const campaignId = p.get("campaign_id");
  if (campaignId && !/^[0-9a-f-]{36}$/i.test(campaignId)) throw badRequest("campaign_id must be a UUID");
  const limit = Math.min(50, Math.max(1, Number(p.get("limit") ?? 20) || 20));
  return NextResponse.json({ generations: await readGenerations(user.id, { workspaceId, campaignId: campaignId ?? undefined, limit }) });
});
