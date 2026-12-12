import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { getSessionUser } from "@/lib/auth/session";
import { answerQuestion, assertOwner, dnaRateLimit, readOwner, sessionByToken } from "@/lib/dna/sessions";

export const runtime = "nodejs";
export const maxDuration = 60;
type Ctx = { params: Promise<{ token: string }> };

const schema = z.object({
  index: z.number().int().min(0).max(40),
  choice: z.enum(["left", "right", "skip", "neither"]),
  ms: z.number().int().min(0).max(3_600_000).nullish(),
});

/** Answer the open question. Returns the next one, or `done` when the result is ready. */
export const POST = route<Ctx>(async (req, { params }) => {
  await dnaRateLimit("answer");
  const body = await parseBody(req, schema);
  const session = await sessionByToken((await params).token);
  const user = await getSessionUser().catch(() => null);
  assertOwner(session, await readOwner(), user);
  return NextResponse.json(await answerQuestion({ session, index: body.index, choice: body.choice, ms: body.ms ?? null, user: user && !user.suspended ? user : null }));
});
