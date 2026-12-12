import { NextResponse } from "next/server";
import { campaignCreateSchema } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { createCampaign, listCampaigns } from "@/lib/campaigns";
import { audit } from "@/lib/audit";
import { z } from "zod";

const createSchema = campaignCreateSchema.extend({
  /** "social_set": nine squares that read as one grid, plus three stories. */
  kind: z.enum(["standard", "social_set"]).default("standard"),
  /** Extra export sizes beyond the channels, as "custom:WIDTHxHEIGHT". */
  custom_sizes: z.array(z.string().regex(/^custom:\d{2,4}x\d{2,4}$/)).max(6).default([]),
});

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
  const body = await parseBody(req, createSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  const id = await createCampaign(user.id, body);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "campaign.create", targetId: id, meta: { channels: body.channels, kind: body.kind } });
  return NextResponse.json({ id }, { status: 201 });
});
