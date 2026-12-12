import { NextResponse } from "next/server";
import { z } from "zod";
import { route } from "@/lib/http";
import { getSessionUser } from "@/lib/auth/session";
import { dnaRateLimit, ensureOwner, startSession } from "@/lib/dna/sessions";

export const runtime = "nodejs";

const schema = z.object({ vs: z.string().max(80).nullish() });

/** Start a quiz. No account needed: the browser gets an owner cookie and the session an unguessable token. */
export const POST = route(async (req) => {
  await dnaRateLimit("start");
  const body = schema.parse(await req.json().catch(() => ({})));
  const user = await getSessionUser().catch(() => null);
  const owner = await ensureOwner();
  const out = await startSession({ owner, userId: user && !user.suspended ? user.id : null, vsToken: body.vs ?? null });
  return NextResponse.json(out, { status: 201 });
});
