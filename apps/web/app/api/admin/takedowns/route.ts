import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiAdmin, listNotices, STRIKE_LIMIT } from "@/lib/admin";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  await apiAdmin();
  const raw = new URL(req.url).searchParams.get("status");
  const status = raw && ["received", "actioned", "rejected"].includes(raw) ? raw : null;
  return NextResponse.json({ notices: await listNotices(status), strike_limit: STRIKE_LIMIT });
});
