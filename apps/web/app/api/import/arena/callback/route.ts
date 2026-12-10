import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { apiUser } from "@/lib/api-auth";
import { arenaHandleCallback } from "@/lib/imports/arena";
import { HttpError } from "@/lib/http";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const u = new URL(req.url);
  try {
    await apiUser();
    const code = u.searchParams.get("code");
    const state = u.searchParams.get("state");
    if (!code || !state) throw new HttpError(400, "bad_request", "Missing code");
    const slug = await arenaHandleCallback(code, state);
    return NextResponse.redirect(`${env().APP_URL}/w/${slug}/library?import=arena`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Are.na connection failed";
    return NextResponse.redirect(`${env().APP_URL}/app?error=${encodeURIComponent(msg)}`);
  }
}
