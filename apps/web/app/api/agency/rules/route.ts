import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { createRule, listRules, ruleInputSchema } from "@/lib/agency/rules";
import { DEFAULT_TOLERANCE, PASS_SCORE, REVIEW_SCORE } from "@/lib/agency/consistency-model";

export const runtime = "nodejs";

/** Brand rules: approved colours (with tolerance), fonts and written rules, each mandatory, preferred, experimental or prohibited. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json({ rules: await listRules(user.id, workspaceId), defaults: { tolerance: DEFAULT_TOLERANCE, pass: PASS_SCORE, review: REVIEW_SCORE } });
});

export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, z.object({ workspace_id: z.string().uuid() }).passthrough());
  await assertWorkspace(user, body.workspace_id, "editor");
  return NextResponse.json({ rule: await createRule(user.id, body.workspace_id, ruleInputSchema.parse(body)) }, { status: 201 });
});
