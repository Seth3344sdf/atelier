import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { getSessionUser } from "@/lib/auth/session";
import { assertOwner, deleteSession, dnaRateLimit, readOwner, sessionByToken, setVisibility } from "@/lib/dna/sessions";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ token: string }> };

const schema = z.object({ visibility: z.enum(["link", "private", "off"]) });

/** Who can see a result: anyone with the link, only its owner, or nobody (switched off). */
export const PATCH = route<Ctx>(async (req, { params }) => {
  await dnaRateLimit("answer");
  const body = await parseBody(req, schema);
  const session = await sessionByToken((await params).token);
  assertOwner(session, await readOwner(), await getSessionUser().catch(() => null));
  await setVisibility(session, body.visibility);
  return NextResponse.json({ visibility: body.visibility });
});

/** Delete a result for good: its page, cards, answers, comparisons and guesses. */
export const DELETE = route<Ctx>(async (_req, { params }) => {
  await dnaRateLimit("answer");
  const session = await sessionByToken((await params).token);
  assertOwner(session, await readOwner(), await getSessionUser().catch(() => null));
  await deleteSession(session);
  return NextResponse.json({ deleted: true });
});
