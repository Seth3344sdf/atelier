import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { applyTreatment } from "@/lib/editor/treatments";

export const runtime = "nodejs";
export const maxDuration = 120;

const schema = z.object({ workspace_id: uuid, treatment_id: uuid, asset_id: uuid, idempotency_key: z.string().min(8).max(120).regex(/^[\w.:-]+$/).optional() });

/** Apply a saved treatment to one image. The client calls this once per selected image and shows each result. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  const r = await applyTreatment(user.id, { workspaceId: body.workspace_id, treatmentId: body.treatment_id, assetId: body.asset_id, idempotencyKey: body.idempotency_key });
  return NextResponse.json(r, { status: r.status === "queued" ? 202 : 200 });
});
