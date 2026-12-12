import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { claimSession } from "@/lib/dna/claim";
import { assertOwner, readOwner, sessionByToken } from "@/lib/dna/sessions";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ token: string }> };

/** Keep a quiz result: it becomes the account's and seeds a personal taste profile. Needs the browser that took the quiz. */
export const POST = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  await rateLimit("default", user.id);
  const session = await sessionByToken((await params).token);
  assertOwner(session, await readOwner(), user);
  const out = await claimSession({ sessionId: session.id, userId: user.id });
  return NextResponse.json({ workspace_slug: out.workspaceSlug, track_id: out.trackId, already: out.already });
});
