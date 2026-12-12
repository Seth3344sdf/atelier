import { NextResponse } from "next/server";
import { uuid } from "@atelier/shared";
import { route, badRequest } from "@/lib/http";
import { compareVersions, trackTimeline } from "@/lib/taste/insights";
import { query, tasteContext } from "../_shared";

export const runtime = "nodejs";

/** The versions of one profile as a timeline; with `a` and `b`, two versions side by side. */
export const GET = route(async (req) => {
  const q = query(req);
  const { user, workspaceId, track } = await tasteContext(q, "viewer");
  const a = q.p.get("a");
  const b = q.p.get("b");
  if (a || b) {
    if (!uuid.safeParse(a).success || !uuid.safeParse(b).success) throw badRequest("Choose two versions to compare");
    return NextResponse.json(await compareVersions(user.id, workspaceId, a!, b!));
  }
  return NextResponse.json({ track: { id: track.id, name: track.name, kind: track.kind, is_default: track.is_default }, ...(await trackTimeline(user.id, workspaceId, track)) });
});
