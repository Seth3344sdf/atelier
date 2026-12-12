import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { checkRequestSchema, runConsistencyCheck } from "@/lib/agency/consistency";

export const runtime = "nodejs";
export const maxDuration = 300;

/** "Check consistency" on up to 12 images. Costs no credits. Says whether Claude or the basic check answered. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, checkRequestSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  return NextResponse.json(await runConsistencyCheck(user.id, body));
});
