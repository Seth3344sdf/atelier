import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { audit } from "@/lib/audit";
import { decideDrift, trackDrift } from "@/lib/taste/insights";
import { DRIFT_MIN_LIKES, DRIFT_THRESHOLD } from "@/lib/taste/drift";
import { query, tasteContext } from "../_shared";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Is this profile's taste moving? Recent signals against the active version. */
export const GET = route(async (req) => {
  const q = query(req);
  const { workspaceId, track } = await tasteContext(q, "viewer");
  const d = await trackDrift(workspaceId, track);
  return NextResponse.json({ ...d, thresholds: { min_likes: DRIFT_MIN_LIKES, score: DRIFT_THRESHOLD } });
});

const schema = z.object({ workspace_id: uuid, track_id: uuid.optional(), action: z.enum(["update", "keep", "snooze"]) });

/** Update (rebuild now), Keep (do not mention this drift again) or Not now (ask again in a week). */
export const POST = route(async (req) => {
  const body = await parseBody(req, schema);
  const { user, workspaceId, track } = await tasteContext({ workspaceId: body.workspace_id, trackId: body.track_id }, "editor");
  if (body.action === "update") await rateLimit("generate", user.id);
  const r = await decideDrift(workspaceId, track, body.action);
  await audit({ workspaceId, actorId: user.id, action: `taste.drift_${body.action}`, targetType: "taste_track", targetId: track.id });
  return NextResponse.json(r);
});
