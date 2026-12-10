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
  const r = await startGeneration(user.id, body);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "generation.start", targetId: r.generationId, meta: { mode: body.mode, n: body.num_outputs, size: body.size_preset, credits: r.credits } });
  return NextResponse.json(
    { id: r.generationId, width: r.width, height: r.height, credits: r.credits, final_prompt: r.finalPrompt, negative_prompt: r.negativePrompt },
    { status: 202 },
  );
});
