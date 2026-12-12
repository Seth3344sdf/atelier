import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { createTrack, listTracks } from "@/lib/taste/tracks";
import { TRACK_KINDS } from "@/lib/taste/model";
import { audit } from "@/lib/audit";
import { asUser } from "@/lib/db";

export const runtime = "nodejs";

/** The taste profiles this person can see in the workspace (for the Brand page switcher and the Taste picker). */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id") ?? "";
  await assertWorkspace(user, workspaceId, "viewer");
  const tracks = await listTracks(user.id, workspaceId);
  const built = await asUser(user.id, (tx) => tx<{ track_id: string; version: number }[]>`
    select track_id, version from taste_profiles where workspace_id = ${workspaceId} and track_active`);
  const version = new Map(built.map((b) => [b.track_id, b.version]));
  return NextResponse.json({
    tracks: tracks.map((t) => ({
      id: t.id, kind: t.kind, name: t.name, is_default: t.is_default, is_mine: t.owner_user_id === user.id,
      learning_paused: t.learning_paused, version: version.get(t.id) ?? null,
    })),
  });
});

const createSchema = z.object({
  workspace_id: uuid,
  kind: z.enum(TRACK_KINDS),
  name: z.string().trim().max(60).optional(),
  /** Start as a copy of this profile's current version. */
  seed_from_track_id: uuid.nullable().optional(),
});

export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, createSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  const track = await createTrack({ workspaceId: body.workspace_id, userId: user.id, kind: body.kind, name: body.name, seedFromTrackId: body.seed_from_track_id });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.track_create", targetType: "taste_track", targetId: track.id, meta: { kind: track.kind, seeded: Boolean(body.seed_from_track_id) } });
  return NextResponse.json({ track: { id: track.id, kind: track.kind, name: track.name, is_default: track.is_default } }, { status: 201 });
});
