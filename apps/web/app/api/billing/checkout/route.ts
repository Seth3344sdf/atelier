import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { checkoutRequestSchema, createCheckout } from "@/lib/billing";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

/** Owner only: returns a hosted Stripe Checkout (or portal) URL. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const { workspace_id, item } = await parseBody(req, checkoutRequestSchema);
  const { ws } = await assertWorkspace(user, workspace_id, "owner");
  const out = await createCheckout(ws, user, item);
  await audit({ workspaceId: ws.id, actorId: user.id, action: "billing.checkout", meta: { item, via: out.via } });
  return NextResponse.json(out);
});
