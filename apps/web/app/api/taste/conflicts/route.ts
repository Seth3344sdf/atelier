import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { audit } from "@/lib/audit";
import { resolveConflict, trackConflicts } from "@/lib/taste/insights";
import { query, tasteContext } from "../_shared";

export const runtime = "nodejs";

/** Preferences that contradict each other, each with its evidence and the ways to settle it. */
export const GET = route(async (req) => {
  const q = query(req);
  const { workspaceId, track } = await tasteContext(q, "viewer");
  return NextResponse.json(await trackConflicts(workspaceId, track));
});

const schema = z.object({ workspace_id: uuid, track_id: uuid.optional(), conflict_id: z.string().min(3).max(80), resolution: z.string().min(2).max(40) });

/** Apply one of the resolutions the server offered for a conflict. */
export const POST = route(async (req) => {
  const body = await parseBody(req, schema);
  const { user, workspaceId, track } = await tasteContext({ workspaceId: body.workspace_id, trackId: body.track_id }, "editor");
  const r = await resolveConflict({ workspaceId, track, userId: user.id, conflictId: body.conflict_id, resolution: body.resolution });
  await audit({ workspaceId, actorId: user.id, action: "taste.conflict_resolve", targetType: "taste_track", targetId: track.id, meta: { conflict: body.conflict_id, resolution: body.resolution } });
  return NextResponse.json(r);
});
