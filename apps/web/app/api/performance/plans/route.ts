import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { audit } from "@/lib/audit";
import { planSchema } from "@/lib/performance/schemas";
import { createPlan, listPlans } from "@/lib/performance/actions";
import { memberFor, memberFromQuery } from "../_shared";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const { user, workspaceId } = await memberFromQuery(req);
  return NextResponse.json({ plans: await listPlans(user.id, workspaceId) });
});

/** Save a test plan. Nothing is sent to any ad platform. */
export const POST = route(async (req) => {
  const body = await parseBody(req, planSchema);
  const { user } = await memberFor(body.workspace_id, "editor");
  const id = await createPlan(user.id, body);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "performance.plan.create", targetId: id, meta: { daily_cap: body.daily_cap, total_cap: body.total_cap, end_date: body.end_date } });
  return NextResponse.json({ id }, { status: 201 });
});
