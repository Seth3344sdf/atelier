import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, clientIp } from "@/lib/http";
import { checkPasscode, resolvePublicLink } from "@/lib/reviews/links";
import { reviewRateLimit } from "@/lib/reviews/limits";
import { PUBLIC_HEADERS, grantPasscode } from "@/lib/reviews/public";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ token: string }> };

/** Enter the passcode. Eight attempts per ten minutes per address and link. */
export const POST = route<Ctx>(async (req, { params }) => {
  const token = (await params).token;
  await reviewRateLimit("passcode", `${clientIp(req)}:${token.slice(0, 12)}`);
  const body = await parseBody(req, z.object({ passcode: z.string().min(1).max(64) }));
  const link = await resolvePublicLink(token);
  if (!link) return NextResponse.json({ error: "not_found", message: "This link is not available" }, { status: 404, headers: PUBLIC_HEADERS });
  if (link.passcode_hash && !checkPasscode(link, body.passcode)) {
    return NextResponse.json({ error: "wrong_passcode", message: "That passcode is not right" }, { status: 403, headers: PUBLIC_HEADERS });
  }
  await grantPasscode(link);
  return NextResponse.json({ ok: true }, { headers: PUBLIC_HEADERS });
});
