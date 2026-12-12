import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { audit } from "@/lib/audit";
import { updateTrackSettings } from "@/lib/taste/insights";
import { parseSettings, TUNABLE_KINDS } from "@/lib/taste/settings";
import { resolveWeights, SIGNAL_WEIGHTS, WEIGHT_BOUNDS } from "@/lib/taste/weights";
import { query, tasteContext } from "../_shared";

export const runtime = "nodejs";

function view(raw: unknown) {
  const s = parseSettings(raw);
  const weights = resolveWeights(s.weights);
  return {
    experimentation: s.experimentation,
    weights: TUNABLE_KINDS.map((k) => ({ kind: k, label: SIGNAL_WEIGHTS[k].label, intent: SIGNAL_WEIGHTS[k].intent, value: weights[k], default: SIGNAL_WEIGHTS[k].weight, min: WEIGHT_BOUNDS[k][0], max: WEIGHT_BOUNDS[k][1], changed: weights[k] !== SIGNAL_WEIGHTS[k].weight })),
  };
}

/** A profile's signal weights (defaults with this profile's changes) and its experimentation setting. */
export const GET = route(async (req) => {
  const q = query(req);
  const { track } = await tasteContext(q, "viewer");
  return NextResponse.json(view(track.settings));
});

const schema = z.object({
  workspace_id: uuid,
  track_id: uuid.optional(),
  /** Points per signal kind; null restores every default. Values outside the allowed range are pulled back into it. */
  weights: z.record(z.string(), z.number().finite()).nullable().optional(),
  experimentation: z.number().min(0).max(1).optional(),
});

export const PATCH = route(async (req) => {
  const body = await parseBody(req, schema);
  const { user, workspaceId, track } = await tasteContext({ workspaceId: body.workspace_id, trackId: body.track_id }, "editor");
  const next = await updateTrackSettings(track, { weights: body.weights === null ? {} : body.weights, experimentation: body.experimentation });
  await audit({ workspaceId, actorId: user.id, action: "taste.settings", targetType: "taste_track", targetId: track.id, meta: { weights: next.weights, experimentation: next.experimentation } });
  return NextResponse.json(view(next));
});
