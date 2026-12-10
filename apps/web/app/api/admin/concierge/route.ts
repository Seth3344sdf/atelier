import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { apiAdmin, listConcierge } from "@/lib/admin";
import { createConciergeWorkspace } from "@/lib/concierge";
import { foundingSlotsLeft } from "@/lib/billing";

export const runtime = "nodejs";

export const GET = route(async () => {
  await apiAdmin();
  return NextResponse.json({ workspaces: await listConcierge(), founding_slots_left: await foundingSlotsLeft() });
});

const createSchema = z.object({
  brand_name: z.string().trim().min(1).max(80),
  founder_email: z.string().trim().email().max(254),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/, "3–48 characters: lowercase letters, digits and hyphens"),
  /** What the founder agreed to, in their words or ours (stored verbatim with a timestamp). */
  consent: z.string().trim().min(20).max(2000),
  consent_confirmed: z.literal(true, { errorMap: () => ({ message: "Confirm the founder gave consent" }) }),
  founding: z.boolean().default(true),
});

/** Concierge onboarding: create a workspace for a founding brand, with recorded consent. */
export const POST = route(async (req) => {
  const admin = await apiAdmin();
  const body = await parseBody(req, createSchema);
  const out = await createConciergeWorkspace({
    adminId: admin.id, brandName: body.brand_name, founderEmail: body.founder_email.toLowerCase(), slug: body.slug,
    consent: body.consent, founding: body.founding,
  });
  return NextResponse.json(out, { status: 201 });
});
