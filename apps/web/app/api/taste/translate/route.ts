import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { audit } from "@/lib/audit";
import { activeTaste } from "@/lib/taste/repo";
import { translateTrack, translationsOf } from "@/lib/taste/insights";
import { query, tasteContext } from "../_shared";

export const runtime = "nodejs";
export const maxDuration = 120;

/** The profile expressed for fashion, interiors, photography and graphic design, if it has been translated. */
export const GET = route(async (req) => {
  const q = query(req);
  const { workspaceId, track } = await tasteContext(q, "viewer");
  const active = await activeTaste(workspaceId, null, track.id);
  return NextResponse.json({ track: { id: track.id, name: track.name }, translations: translationsOf(track), profile_version: active?.version ?? null });
});

const schema = z.object({ workspace_id: uuid, track_id: uuid.optional() });

/** Translate (or translate again). One Claude request when Claude is available; otherwise the local version, labelled. */
export const POST = route(async (req) => {
  const body = await parseBody(req, schema);
  const { user, workspaceId, track } = await tasteContext({ workspaceId: body.workspace_id, trackId: body.track_id }, "editor");
  await rateLimit("generate", user.id);
  const translations = await translateTrack(workspaceId, track);
  await audit({ workspaceId, actorId: user.id, action: "taste.translate", targetType: "taste_track", targetId: track.id, meta: { source: translations.source } });
  return NextResponse.json({ translations });
});
