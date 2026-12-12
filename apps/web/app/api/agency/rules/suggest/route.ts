import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { suggestRules, suggestRulesFromDocument } from "@/lib/agency/rules";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * Suggest rules from the brand kit and taste profile, or from one guideline document (`item_id`).
 * Suggestions arrive as experimental and unconfirmed: a person confirms each before it binds.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, z.object({ workspace_id: z.string().uuid(), item_id: z.string().uuid().optional() }));
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  if (body.item_id) return NextResponse.json(await suggestRulesFromDocument(user.id, body.workspace_id, body.item_id));
  return NextResponse.json({ ...(await suggestRules(user.id, body.workspace_id)), source: "local" as const });
});
