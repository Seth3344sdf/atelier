import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiAdmin, listFeedback } from "@/lib/admin";

export const runtime = "nodejs";

export const GET = route(async () => {
  await apiAdmin();
  return NextResponse.json({ responses: await listFeedback() });
});
