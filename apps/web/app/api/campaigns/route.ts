import { NextResponse } from "next/server";
import { campaignCreateSchema } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { createCampaign, listCampaigns } from "@/lib/campaigns";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json({ campaigns: await listCampaigns(user.id, workspaceId) });
});

/** Create a campaign from a moodboard: brief + channels. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, campaignCreateSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  const id = await createCampaign(user.id, body);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "campaign.create", targetId: id, meta: { channels: body.channels } });
  return NextResponse.json({ id }, { status: 201 });
});
