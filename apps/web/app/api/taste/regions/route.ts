import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser, serviceDb } from "@/lib/db";
import { listRegions, recordSignal, removeRegion } from "@/lib/taste/signals";
import { REGION_ASPECTS, regionBoxSchema } from "@/lib/taste/model";
import { maybeQueueTasteRebuild } from "@/lib/processing";

export const runtime = "nodejs";

/** The regions people marked on one image (what they like or dislike about a part of it). */
export const GET = route(async (req) => {
  const user = await apiUser();
  const params = new URL(req.url).searchParams;
  const workspaceId = params.get("workspace_id") ?? "";
  const assetId = params.get("asset_id") ?? "";
  if (!uuid.safeParse(assetId).success) throw badRequest("asset_id is required");
  await assertWorkspace(user, workspaceId, "viewer");
  const regions = await listRegions(user.id, workspaceId, assetId);
  return NextResponse.json({
    regions: regions.map((r) => ({ id: r.id, kind: r.kind, region: r.region, aspects: r.aspects, note: r.note, mine: r.user_id === user.id, created_at: r.created_at })),
  });
});

const createSchema = z.object({
  workspace_id: uuid,
  asset_id: uuid,
  kind: z.enum(["like", "dislike"]),
  region: regionBoxSchema,
  aspects: z.array(z.enum(REGION_ASPECTS)).max(REGION_ASPECTS.length).default([]),
  note: z.string().trim().max(300).optional(),
  /** Defaults to the profile the image was generated with, else the brand profile. */
  track_id: uuid.optional(),
});

/** Mark a region of an image as liked or disliked. Stored as a region signal with the box. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, createSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  const [asset] = await asUser(user.id, (tx) => tx<{ id: string; generation_id: string | null }[]>`
    select id, generation_id from assets where id = ${body.asset_id} and workspace_id = ${body.workspace_id} and status = 'active'`);
  if (!asset) throw notFound("Image not found in this workspace");
  let trackId = body.track_id ?? null;
  if (!trackId) {
    const [t] = await serviceDb()<{ id: string }[]>`
      select public.taste_track_for_feedback(${body.workspace_id}::uuid, ${asset.generation_id}::uuid, ${asset.id}::uuid, ${user.id}::uuid) as id`;
    trackId = t?.id ?? null;
  }
  const id = await recordSignal({
    workspaceId: body.workspace_id, trackId, userId: user.id, assetId: asset.id, generationId: asset.generation_id,
    kind: body.kind === "like" ? "region_like" : "region_dislike", region: body.region, aspects: body.aspects,
    note: body.note || null, source: "region",
  });
  if (!id) return NextResponse.json({ ok: true, recorded: false, reason: "Learning is paused for this profile" });
  const queued = await maybeQueueTasteRebuild(body.workspace_id, "feedback").catch(() => false);
  return NextResponse.json({ ok: true, recorded: true, id, rebuild_queued: queued }, { status: 201 });
});

export const DELETE = route(async (req) => {
  const user = await apiUser();
  const params = new URL(req.url).searchParams;
  const workspaceId = params.get("workspace_id") ?? "";
  const id = params.get("id") ?? "";
  if (!uuid.safeParse(id).success) throw badRequest("id is required");
  await assertWorkspace(user, workspaceId, "editor");
  await removeRegion(user.id, workspaceId, id);
  return NextResponse.json({ ok: true });
});
