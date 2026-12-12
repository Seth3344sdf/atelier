import { NextResponse } from "next/server";
import { route, badRequest, clientIp } from "@/lib/http";
import { resolvePublicLink } from "@/lib/reviews/links";
import { reviewRateLimit } from "@/lib/reviews/limits";
import { addClientDecision } from "@/lib/reviews/feedback";
import { PUBLIC_HEADERS, passcodeSatisfied, publicView } from "@/lib/reviews/public";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ token: string }> };

/** A reviewer with the link (and the passcode, when set) writes to this review only. Returns the refreshed page data. */
export const POST = route<Ctx>(async (req, { params }) => {
  const token = (await params).token;
  await reviewRateLimit("write", `${clientIp(req)}:${token.slice(0, 12)}`);
  const link = await resolvePublicLink(token);
  if (!link) return NextResponse.json({ error: "not_found", message: "This link is not available" }, { status: 404, headers: PUBLIC_HEADERS });
  if (!(await passcodeSatisfied(link))) return NextResponse.json({ locked: true }, { status: 401, headers: PUBLIC_HEADERS });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw badRequest("Body must be JSON");
  }
  await addClientDecision(link, body);
  return NextResponse.json(await publicView(link), { status: 201, headers: PUBLIC_HEADERS });
});
