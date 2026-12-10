import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { arenaConfigured, arenaOwnChannels, arenaToken } from "@/lib/imports/arena";

export const runtime = "nodejs";

/** The signed-in Are.na user's own channels (requires the short-lived Are.na cookie). */
export const GET = route(async () => {
  await apiUser();
  if (!arenaConfigured()) return NextResponse.json({ configured: false, connected: false, channels: [] });
  let token: string;
  try {
    token = await arenaToken();
  } catch {
    return NextResponse.json({ configured: true, connected: false, channels: [] });
  }
  const { channels, me } = await arenaOwnChannels(token);
  return NextResponse.json({ configured: true, connected: true, username: me.username ?? null, channels: channels.map((c) => ({ slug: c.slug, title: c.title, length: c.length ?? null })) });
});
