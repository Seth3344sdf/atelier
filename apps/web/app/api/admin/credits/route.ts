import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiAdmin } from "@/lib/admin";
import { grantMonthlyCredits } from "@/lib/billing";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

/** Run the daily monthly-credit grants now (idempotent; Inngest runs it daily). */
export const POST = route(async () => {
  const admin = await apiAdmin();
  const out = await grantMonthlyCredits();
  await audit({ actorId: admin.id, action: "credits.monthly_run", meta: out });
  return NextResponse.json(out);
});
