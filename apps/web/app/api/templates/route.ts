import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { listTemplates, TEMPLATE_CATEGORIES } from "@/lib/templates";

export const runtime = "nodejs";

/** Template gallery: template boards from showcase workspaces (CC0 / brand-owned / generated images only). */
export const GET = route(async (req) => {
  const user = await apiUser();
  const raw = new URL(req.url).searchParams.get("category");
  const category = raw && (TEMPLATE_CATEGORIES as readonly string[]).includes(raw) ? raw : null;
  return NextResponse.json({ templates: await listTemplates(user.id, { category }), categories: TEMPLATE_CATEGORIES });
});
