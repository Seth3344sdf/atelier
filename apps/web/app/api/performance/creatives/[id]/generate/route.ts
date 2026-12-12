import { NextResponse } from "next/server";
import { route, parseBody, uuidParam } from "@/lib/http";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { variationStartSchema } from "@/lib/performance/schemas";
import { startVariation } from "@/lib/performance/actions";
import { memberFor } from "../../../_shared";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** Start a normal generation (variation mode, brand taste on) from this ad's linked image. Charges credits. */
export const POST = route<Ctx>(async (req, { params }) => {
  const id = uuidParam((await params).id);
  const body = await parseBody(req, variationStartSchema);
  const { user } = await memberFor(body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  const r = await startVariation(user.id, body.workspace_id, id, body.prompt);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "performance.variation", targetId: r.generation_id, meta: { creative_id: id, credits: r.credits, title: body.title } });
  return NextResponse.json(r, { status: 202 });
});
