import { NextResponse } from "next/server";
import { z } from "zod";
import { CHANNEL_IDS, overlaySchema, type ChannelId } from "@atelier/shared";
import { route, parseBody, uuidParam, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser } from "@/lib/db";
import { rateLimit } from "@/lib/rate-limit";
import { createSeasonalVersion, exportCampaign, generateCampaignOptions, getCampaign, setFavorites, CAMPAIGN_OPTIONS, SEASONAL_MAX_IMAGES } from "@/lib/campaigns";
import { recordApproval, submitCampaign, withdrawCampaign } from "@/lib/agency/approvals";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

async function load(userId: string, id: string) {
  const c = await getCampaign(userId, id);
  if (!c) throw notFound("Campaign not found");
  return c;
}

export const GET = route(async (_req, ctx: Ctx) => {
  const user = await apiUser();
  const c = await load(user.id, uuidParam((await ctx.params).id));
  return NextResponse.json(c);
});

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("generate"), count: z.number().int().min(1).max(12).default(CAMPAIGN_OPTIONS) }),
  z.object({ action: z.literal("favorites"), asset_ids: z.array(z.string().uuid()).max(50) }),
  z.object({ action: z.literal("export"), file_format: z.enum(["png", "jpg", "webp"]).default("jpg"), overlay: overlaySchema.optional() }),
  z.object({ action: z.literal("submit") }),
  z.object({ action: z.literal("withdraw") }),
  z.object({ action: z.literal("approve"), decision: z.enum(["approved", "changes_requested"]), note: z.string().trim().max(1000).optional() }),
  z.object({ action: z.literal("seasonal"), season: z.string().trim().min(2).max(40), note: z.string().trim().max(400).optional(), asset_ids: z.array(z.string().uuid()).min(1).max(SEASONAL_MAX_IMAGES) }),
]);

/** Campaign steps: generate options → pick favourites → expand to every channel size and export. */
export const POST = route(async (req, ctx: Ctx) => {
  const user = await apiUser();
  const id = uuidParam((await ctx.params).id);
  const body = await parseBody(req, actionSchema);
  const { campaign } = await load(user.id, id);
  await assertWorkspace(user, campaign.workspace_id, "editor");
  if (body.action === "generate") {
    await rateLimit("generate", user.id);
    const r = await generateCampaignOptions(user.id, campaign, body.count);
    await audit({ workspaceId: campaign.workspace_id, actorId: user.id, action: "campaign.generate", targetId: id, meta: r });
    return NextResponse.json({ generation_id: r.generationId, story_generation_id: r.storyGenerationId ?? null, references: r.references }, { status: 202 });
  }
  if (body.action === "submit") return NextResponse.json({ approval_state: await submitCampaign(id, user.id) });
  if (body.action === "withdraw") {
    await withdrawCampaign(id, user.id);
    return NextResponse.json({ approval_state: "draft" });
  }
  if (body.action === "approve") return NextResponse.json({ approval_state: await recordApproval(id, user.id, body.decision, body.note) });
  if (body.action === "seasonal") {
    await rateLimit("generate", user.id);
    const r = await createSeasonalVersion(user.id, campaign, body);
    return NextResponse.json(r, { status: 202 });
  }
  if (body.action === "favorites") {
    await setFavorites(user.id, campaign, body.asset_ids);
    return NextResponse.json({ ok: true });
  }
  await rateLimit("export", user.id);
  const exportId = await exportCampaign(user.id, campaign, body);
  await audit({ workspaceId: campaign.workspace_id, actorId: user.id, action: "campaign.export", targetId: id, meta: { exportId } });
  return NextResponse.json({ export_id: exportId }, { status: 202 });
});

const patchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  brief: z.string().trim().min(5).max(2000).optional(),
  channels: z.array(z.enum(CHANNEL_IDS as [ChannelId, ...ChannelId[]])).min(1).max(8).optional(),
  /** Extra export sizes beyond the channels, as "custom:WIDTHxHEIGHT". */
  custom_sizes: z.array(z.string().regex(/^custom:\d{2,4}x\d{2,4}$/)).max(6).optional(),
});

export const PATCH = route(async (req, ctx: Ctx) => {
  const user = await apiUser();
  const id = uuidParam((await ctx.params).id);
  const body = await parseBody(req, patchSchema);
  const { campaign } = await load(user.id, id);
  await assertWorkspace(user, campaign.workspace_id, "editor");
  await asUser(user.id, async (tx) => {
    if (body.name) await tx`update campaigns set name = ${body.name} where id = ${id}`;
    if (body.brief) await tx`update campaigns set brief = ${body.brief} where id = ${id}`;
    if (body.channels) await tx`update campaigns set channels = ${body.channels} where id = ${id}`;
    if (body.custom_sizes) await tx`update campaigns set meta = meta || ${tx.json({ custom_sizes: body.custom_sizes } as never)} where id = ${id}`;
  });
  return NextResponse.json({ ok: true });
});

export const DELETE = route(async (_req, ctx: Ctx) => {
  const user = await apiUser();
  const id = uuidParam((await ctx.params).id);
  const { campaign } = await load(user.id, id);
  await assertWorkspace(user, campaign.workspace_id, "editor");
  await asUser(user.id, (tx) => tx`delete from campaigns where id = ${id}`);
  await audit({ workspaceId: campaign.workspace_id, actorId: user.id, action: "campaign.delete", targetId: id });
  return NextResponse.json({ ok: true });
});
