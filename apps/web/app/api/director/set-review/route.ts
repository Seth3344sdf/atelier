import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { latestSetReview, reviewSet, setReviewRequestSchema } from "@/lib/director/insights";

export const runtime = "nodejs";
export const maxDuration = 180;

const query = z.object({ workspace_id: z.string().uuid(), campaign_id: z.string().uuid() });

/** The last "review as a set" of a campaign, if there is one. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const q = query.parse(Object.fromEntries(new URL(req.url).searchParams));
  await assertWorkspace(user, q.workspace_id, "viewer");
  return NextResponse.json({ review: await latestSetReview(user.id, q.workspace_id, q.campaign_id) });
});

/** Review a campaign's favourites (or a selection) as a set: which images break it, and what to change. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, setReviewRequestSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  return NextResponse.json(await reviewSet(user.id, body));
});
