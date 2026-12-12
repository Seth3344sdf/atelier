import { NextResponse } from "next/server";
import { z } from "zod";
import { route } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { patterns, rejections, trends } from "@/lib/director/insights";

export const runtime = "nodejs";
export const maxDuration = 120;

const query = z.object({
  workspace_id: z.string().uuid(),
  kind: z.enum(["patterns", "rejections", "trends"]),
  track_id: z.string().uuid().optional(),
  n: z.coerce.number().int().min(8).max(30).optional(),
});

/** What the workspace's own record shows: repetition in recent work, why things were rejected, what is moving in recent saves. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const q = query.parse(Object.fromEntries(new URL(req.url).searchParams));
  await assertWorkspace(user, q.workspace_id, "viewer");
  await rateLimit(q.kind === "trends" ? "stock" : "default", user.id);
  if (q.kind === "patterns") return NextResponse.json(await patterns(user.id, q.workspace_id, q.n));
  if (q.kind === "rejections") return NextResponse.json(await rejections(user.id, q.workspace_id, q.track_id));
  return NextResponse.json(await trends(user.id, q.workspace_id));
});
