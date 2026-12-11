import { NextResponse } from "next/server";
import { z } from "zod";
import { clientIp, parseBody, route, HttpError } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { createMagicLink } from "@/lib/auth/magic-link";
import { env } from "@/lib/env";

const schema = z.object({ email: z.string().email().max(200), next: z.string().max(500).optional() });

export const POST = route(async (req) => {
  if (env().authMode !== "local") throw new HttpError(400, "use_supabase", "Sign-in is handled by Supabase Auth");
  const { email, next } = await parseBody(req, schema);
  await rateLimit("auth", `${clientIp(req)}:${email.toLowerCase()}`);
  const safe = next && next.startsWith("/") && !next.startsWith("//") ? next : "/app";
  const { url } = await createMagicLink(email, safe);
  // Showing the link on the page means "no authentication", so never in production.
  const showLink = !env().RESEND_API_KEY && env().NODE_ENV !== "production";
  return NextResponse.json({ ok: true, ...(showLink ? { devLink: url } : {}) });
});
