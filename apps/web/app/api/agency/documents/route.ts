import { NextResponse } from "next/server";
import { z } from "zod";
import { route, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { briefRequestSchema, createBrief, createPresentation, presentationRequestSchema } from "@/lib/agency/documents";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Make a shareable document: `type: "brief"` (a brief for an external designer) or
 * `type: "presentation"` (a white-label presentation of a campaign). Returns its link.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw badRequest("Body must be JSON");
  }
  const head = z.object({ type: z.enum(["brief", "presentation"]), workspace_id: z.string().uuid() }).parse(raw);
  await assertWorkspace(user, head.workspace_id, "editor");
  await rateLimit("invite", user.id);
  const link = head.type === "brief" ? await createBrief(user.id, briefRequestSchema.parse(raw)) : await createPresentation(user.id, presentationRequestSchema.parse(raw));
  return NextResponse.json(link, { status: 201 });
});
