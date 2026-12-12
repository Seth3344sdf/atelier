import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { listPredictions, predictRejections, riskRequestSchema } from "@/lib/director/insights";

export const runtime = "nodejs";
export const maxDuration = 120;

const query = z.object({ workspace_id: z.string().uuid(), campaign_id: z.string().uuid().optional() });

/** The latest prediction per image with what happened afterwards, and how the flags have held up so far. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const q = query.parse(Object.fromEntries(new URL(req.url).searchParams));
  await assertWorkspace(user, q.workspace_id, "viewer");
  return NextResponse.json(await listPredictions(user.id, q.workspace_id, q.campaign_id));
});

/** Flag the images of a set a client may reject, with the counts each flag rests on. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, riskRequestSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("default", user.id);
  return NextResponse.json(await predictRejections(user.id, body));
});
