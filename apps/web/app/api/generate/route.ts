import { NextResponse } from "next/server";
import { generateRequestSchema } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { startGeneration } from "@/lib/generation";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

/**
 * Start a generation (any mode). Credits are reserved now and settled when the
 * job finishes (partial/failed runs are refunded). Poll /api/generations/:id.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, generateRequestSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  // An Idempotency-Key header (or `idempotency_key`) makes a retried request return the first generation: nothing is charged twice.
  const key = req.headers.get("idempotency-key");
  const r = await startGeneration(user.id, { ...body, idempotency_key: body.idempotency_key ?? (key && /^[\w.:-]{8,120}$/.test(key) ? key : undefined) });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "generation.start", targetId: r.generationId, meta: { mode: body.mode, n: body.num_outputs, size: body.size_preset, credits: r.credits } });
  return NextResponse.json(
    { id: r.generationId, width: r.width, height: r.height, credits: r.credits, repeated: r.repeated, final_prompt: r.finalPrompt, negative_prompt: r.negativePrompt },
    { status: 202 },
  );
});
