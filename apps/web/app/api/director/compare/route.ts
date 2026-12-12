import { NextResponse } from "next/server";
import { z } from "zod";
import { route } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { compareForDirector } from "@/lib/director/insights";

export const runtime = "nodejs";

const query = z.object({ workspace_id: z.string().uuid(), a: z.string().uuid(), b: z.string().uuid() });

/** A designer's profile against a client's: side by side by dimension, and the points to settle before production. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const q = query.parse(Object.fromEntries(new URL(req.url).searchParams));
  await assertWorkspace(user, q.workspace_id, "viewer");
  return NextResponse.json(await compareForDirector(user.id, q.workspace_id, q.a, q.b));
});
