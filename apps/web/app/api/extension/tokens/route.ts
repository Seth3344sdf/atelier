import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { serviceDb } from "@/lib/db";

export const runtime = "nodejs";

/** The caller's own extension tokens (never the secret, only metadata). */
export const GET = route(async () => {
  const user = await apiUser();
  const rows = await serviceDb()<{ id: string; label: string | null; scopes: string[]; created_at: Date; last_used_at: Date | null; revoked_at: Date | null }[]>`
    select id, label, scopes, created_at, last_used_at, revoked_at from extension_tokens
    where user_id = ${user.id} order by revoked_at nulls first, created_at desc limit 50`;
  return NextResponse.json({ tokens: rows });
});
