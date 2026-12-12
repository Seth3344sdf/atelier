import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { audit } from "@/lib/audit";
import { benchmarkSchema } from "@/lib/performance/schemas";
import { benchmarks, setBenchmarkOptIn } from "@/lib/performance/actions";
import { memberFor, memberFromQuery } from "../_shared";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const { user, workspaceId, role } = await memberFromQuery(req);
  return NextResponse.json({ ...(await benchmarks(user.id, workspaceId)), can_change: role === "owner" });
});

/** Opt in (owner only, explicit confirmation) or out. Opting out takes effect on the next calculation. */
export const POST = route(async (req) => {
  const body = await parseBody(req, benchmarkSchema);
  const { user } = await memberFor(body.workspace_id, "owner");
  await setBenchmarkOptIn(user.id, body.workspace_id, body.action === "opt_in" ? body.industry : null);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: `performance.benchmarks.${body.action}`, meta: body.action === "opt_in" ? { industry: body.industry } : {} });
  return NextResponse.json(await benchmarks(user.id, body.workspace_id));
});
