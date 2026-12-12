import { NextResponse } from "next/server";
import { route, forbidden } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { PILOT_FIXTURES, PILOT_STEPS, summarizePilot } from "@/lib/agency/pilot";

export const runtime = "nodejs";

/** First-50-brands onboarding tracker. Admins only. The rows are fixtures (`fixture: true`), not real brands. */
export const GET = route(async () => {
  const user = await apiUser();
  if (!user.isAdmin) throw forbidden("Admins only");
  return NextResponse.json({ fixture: true, steps: PILOT_STEPS, brands: PILOT_FIXTURES, summary: summarizePilot(PILOT_FIXTURES) });
});
