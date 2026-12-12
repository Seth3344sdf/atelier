import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { getSessionUser } from "@/lib/auth/session";
import { assertOwner, dnaRateLimit, questionFor, readOwner, sessionByToken } from "@/lib/dna/sessions";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ token: string }> };

/** Where a quiz stands: the open question, or that it is complete. Only for the browser or account that owns it. */
export const GET = route<Ctx>(async (_req, { params }) => {
  await dnaRateLimit("answer");
  const session = await sessionByToken((await params).token);
  assertOwner(session, await readOwner(), await getSessionUser().catch(() => null));
  const question = await questionFor(session);
  return NextResponse.json({ status: question ? "active" : session.status, token: session.token, question });
});
