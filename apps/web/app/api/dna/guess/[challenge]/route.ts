import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { submitGuesses } from "@/lib/dna/social";
import { dnaRateLimit, ensureOwner } from "@/lib/dna/sessions";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ challenge: string }> };

const schema = z.object({ guesses: z.array(z.object({ idx: z.number().int().min(0).max(40), guess: z.enum(["left", "right"]) })).min(1).max(20) });

/** Submit guesses at someone's picks; returns the score and what they actually chose. */
export const POST = route<Ctx>(async (req, { params }) => {
  await dnaRateLimit("answer");
  const body = await parseBody(req, schema);
  return NextResponse.json(await submitGuesses({ challengeToken: (await params).challenge, guesser: await ensureOwner(), guesses: body.guesses }));
});
