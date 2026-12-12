import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { getSessionUser } from "@/lib/auth/session";
import { setChallenge } from "@/lib/dna/social";
import { assertOwner, dnaRateLimit, readOwner, sessionByToken } from "@/lib/dna/sessions";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ token: string }> };

/** Create (or switch off) the "guess my picks" link for a result. Owner only: the link reveals individual picks. */
export const POST = route<Ctx>(async (req, { params }) => {
  await dnaRateLimit("answer");
  const body = await parseBody(req, z.object({ on: z.boolean() }));
  const session = await sessionByToken((await params).token);
  assertOwner(session, await readOwner(), await getSessionUser().catch(() => null));
  return NextResponse.json({ challenge_token: await setChallenge(session, body.on) });
});
