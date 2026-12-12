import { NextResponse } from "next/server";
import { generateRequestSchema } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { startGeneration } from "@/lib/generation";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

const EDIT_MODES = ["variation", "edit", "inpaint", "expand", "remove_bg", "upscale"];

/** Editing an existing image (variation, edit, inpaint, expand, remove background, upscale). */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, generateRequestSchema);
  if (!EDIT_MODES.includes(body.mode)) throw badRequest(`mode must be one of ${EDIT_MODES.join(", ")}`);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  // An Idempotency-Key header (or `idempotency_key`) makes a retried request return the first generation: nothing is charged twice.
  const key = req.headers.get("idempotency-key");
  const r = await startGeneration(user.id, { ...body, idempotency_key: body.idempotency_key ?? (key && /^[\w.:-]{8,120}$/.test(key) ? key : undefined) });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "generation.edit", targetId: r.generationId, meta: { mode: body.mode, source: body.source_asset_id } });
  return NextResponse.json({ id: r.generationId, width: r.width, height: r.height, credits: r.credits, repeated: r.repeated }, { status: 202 });
});
