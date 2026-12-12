import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { testSetSchema } from "@/lib/performance/schemas";
import { createTestSet, listTestSets } from "@/lib/performance/actions";
import { AB_LABEL, AB_OPTIONS, AB_VARIABLES } from "@/lib/performance/variations";
import { memberFor, memberFromQuery } from "../_shared";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const { user, workspaceId } = await memberFromQuery(req);
  return NextResponse.json({
    sets: await listTestSets(user.id, workspaceId),
    variables: AB_VARIABLES.map((v) => ({ id: v, label: AB_LABEL[v], options: AB_OPTIONS[v].map((o) => o.label) })),
  });
});

/** Generate an A/B test set: one variant per chosen option, each changing only the chosen variable. One credit per variant. */
export const POST = route(async (req) => {
  const body = await parseBody(req, testSetSchema);
  const { user } = await memberFor(body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  const r = await createTestSet(user.id, body.workspace_id, body);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "performance.test_set", targetId: r.id, meta: { variable: body.variable, variants: r.variants, credits: r.credits } });
  return NextResponse.json(r, { status: 201 });
});
