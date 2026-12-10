import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiAdmin, searchUsers } from "@/lib/admin";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  await apiAdmin();
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 120);
  return NextResponse.json({ users: await searchUsers(q) });
});
