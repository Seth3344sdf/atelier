import { NextResponse } from "next/server";
import { uuid } from "@atelier/shared";
import { route, badRequest } from "@/lib/http";
import { modelOverview } from "@/lib/taste/insights";
import { MIN_TRAIN_PAIRS, RECENCY_HALF_LIFE_DAYS } from "@/lib/taste/preference-model";
import { query, tasteContext } from "../_shared";

export const runtime = "nodejs";

/** The preference model for a profile (`scope=me` for the person's own picks), its held-out accuracy and recent predictions. */
export const GET = route(async (req) => {
  const q = query(req);
  const { user, workspaceId, track } = await tasteContext(q, "viewer");
  const scope = q.p.get("scope") === "me" ? "me" : "everyone";
  // `rank=<generation id>`: also return how this model would order that generation's drafts (not stored).
  const rank = q.p.get("rank");
  if (rank && !uuid.safeParse(rank).success) throw badRequest("rank is not a valid generation id");
  return NextResponse.json({
    track: { id: track.id, name: track.name, kind: track.kind },
    ...(await modelOverview(user.id, workspaceId, track, scope, rank)),
    rules: { min_train_pairs: MIN_TRAIN_PAIRS, half_life_days: RECENCY_HALF_LIFE_DAYS },
  });
});
