import { NextResponse } from "next/server";
import { route, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { readBilling } from "@/lib/billing";

export const runtime = "nodejs";

/** Plan, credits, ledger and Stripe configuration for Settings → Billing. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = uuidParam(new URL(req.url).searchParams.get("workspace_id") ?? undefined);
  await assertWorkspace(user, workspaceId, "viewer");
  return NextResponse.json(await readBilling(user.id, workspaceId));
});
