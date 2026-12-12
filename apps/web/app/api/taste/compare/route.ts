import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { audit } from "@/lib/audit";
import { blendTracks, compareTracks } from "@/lib/taste/insights";
import { TRACK_KINDS } from "@/lib/taste/model";

export const runtime = "nodejs";

/** Compatibility of two taste profiles in one workspace. Both must be visible to the person asking. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id") ?? "";
  await assertWorkspace(user, workspaceId, "viewer");
  const a = p.get("a");
  const b = p.get("b");
  if (!uuid.safeParse(a).success || !uuid.safeParse(b).success) throw badRequest("Choose two profiles to compare");
  return NextResponse.json(await compareTracks(user.id, workspaceId, a!, b!));
});

const blendSchema = z.object({
  workspace_id: uuid,
  name: z.string().trim().min(1).max(60),
  kind: z.enum(TRACK_KINDS).default("professional"),
  sources: z.array(z.object({ track_id: uuid, weight: z.number().min(1).max(100) })).min(2).max(3),
});

/** Blend 2 to 3 profiles into a new one. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, blendSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  const r = await blendTracks({ workspaceId: body.workspace_id, userId: user.id, name: body.name, kind: body.kind, sources: body.sources.map((s) => ({ trackId: s.track_id, weight: s.weight })) });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.blend", targetType: "taste_track", targetId: r.track.id, meta: { sources: body.sources } });
  return NextResponse.json(r, { status: 201 });
});
