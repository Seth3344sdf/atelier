import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { explainFit } from "@/lib/taste/insights";
import { tasteContext } from "../_shared";

export const runtime = "nodejs";
export const maxDuration = 120;

const schema = z.object({ workspace_id: uuid, track_id: uuid.optional(), asset_id: uuid, claude: z.boolean().optional() });

/** Why Atelier thinks an image fits a profile. Local and free by default; `claude: true` spends one Claude request. */
export const POST = route(async (req) => {
  const body = await parseBody(req, schema);
  const { user, workspaceId, track } = await tasteContext({ workspaceId: body.workspace_id, trackId: body.track_id }, "viewer");
  if (body.claude) await rateLimit("generate", user.id);
  const fit = await explainFit(body.asset_id, { workspaceId, trackId: track.id, userId: user.id }, { claude: body.claude });
  return NextResponse.json({ fit, track: { id: track.id, name: track.name } });
});
