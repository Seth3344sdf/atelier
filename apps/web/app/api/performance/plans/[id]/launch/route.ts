import { NextResponse } from "next/server";
import { route, parseBody, uuidParam } from "@/lib/http";
import { audit } from "@/lib/audit";
import { launchSchema } from "@/lib/performance/schemas";
import { launchPlan } from "@/lib/performance/actions";
import { memberFor } from "../../../_shared";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Launch to the connected platform. Owner only; needs a connected account and the total cap typed exactly. */
export const POST = route<Ctx>(async (req, { params }) => {
  const id = uuidParam((await params).id);
  const body = await parseBody(req, launchSchema);
  const { user } = await memberFor(body.workspace_id, "owner");
  const ref = await launchPlan(user.id, body.workspace_id, id, body.typed_cap);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "performance.plan.launch", targetId: id, meta: ref });
  return NextResponse.json(ref);
});
