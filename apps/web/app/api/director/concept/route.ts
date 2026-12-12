import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { conceptRequestSchema, createConcept } from "@/lib/director/store";

export const runtime = "nodejs";
export const maxDuration = 180;

/** A campaign from a direction: sizes for the chosen channels, copy lines, a storyboard, and (optionally) hero images at one credit each. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, conceptRequestSchema.extend({ workspace_id: z.string().uuid() }));
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  return NextResponse.json(await createConcept(user.id, body), { status: 201 });
});
