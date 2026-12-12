import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { deleteTrack, renameTrack, resetTrack, resolveTrack } from "@/lib/taste/tracks";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** Rename a taste profile. */
export const PATCH = route<Ctx>(async (req, ctx) => {
  const user = await apiUser();
  const trackId = uuidParam((await ctx.params).id);
  const body = await parseBody(req, z.object({ workspace_id: uuid, name: z.string().trim().min(1).max(60) }));
  await assertWorkspace(user, body.workspace_id, "editor");
  const track = await renameTrack({ workspaceId: body.workspace_id, trackId, userId: user.id, name: body.name });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.track_rename", targetType: "taste_track", targetId: track.id, meta: { name: track.name } });
  return NextResponse.json({ track: { id: track.id, name: track.name } });
});

const destructive = z.object({
  workspace_id: uuid,
  action: z.enum(["reset", "delete"]),
  /** The profile's name, typed by the person. */
  confirm: z.string().max(80),
});

/**
 * Reset what Atelier learned for this profile, or delete the profile. Both need the profile's
 * name typed as confirmation and both are written to the audit log.
 */
export const POST = route<Ctx>(async (req, ctx) => {
  const user = await apiUser();
  const trackId = uuidParam((await ctx.params).id);
  const body = await parseBody(req, destructive);
  await assertWorkspace(user, body.workspace_id, "editor");
  const track = await resolveTrack(body.workspace_id, trackId, user.id);
  if (body.confirm.trim().toLowerCase() !== track.name.trim().toLowerCase()) throw badRequest(`Type “${track.name}” to confirm`);
  if (body.action === "reset") {
    const removed = await resetTrack({ workspaceId: body.workspace_id, trackId, userId: user.id });
    await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.track_reset", targetType: "taste_track", targetId: trackId, meta: { name: track.name, ...removed } });
    return NextResponse.json({ ok: true, removed });
  }
  const res = await deleteTrack({ workspaceId: body.workspace_id, trackId, userId: user.id });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.track_delete", targetType: "taste_track", targetId: trackId, meta: { name: track.name, kind: track.kind, new_default: res.newDefaultId } });
  return NextResponse.json({ ok: true, new_default_id: res.newDefaultId });
});
