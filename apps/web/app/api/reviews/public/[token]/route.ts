import { NextResponse } from "next/server";
import { route, clientIp } from "@/lib/http";
import { resolvePublicLink, recordView } from "@/lib/reviews/links";
import { reviewRateLimit } from "@/lib/reviews/limits";
import { PUBLIC_HEADERS, passcodeSatisfied, publicView } from "@/lib/reviews/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ token: string }> };

/**
 * The share page's data. No session: the token is the credential. An unknown, expired or revoked
 * token gets the same 404, so links cannot be probed. A passcode-protected link says only that it
 * is locked until the passcode has been entered.
 */
export const GET = route<Ctx>(async (req, { params }) => {
  await reviewRateLimit("view", clientIp(req));
  const link = await resolvePublicLink((await params).token);
  if (!link) return NextResponse.json({ error: "not_found", message: "This link is not available" }, { status: 404, headers: PUBLIC_HEADERS });
  if (!(await passcodeSatisfied(link))) return NextResponse.json({ locked: true }, { status: 401, headers: PUBLIC_HEADERS });
  await recordView(link.id);
  return NextResponse.json(await publicView(link), { headers: PUBLIC_HEADERS });
});
