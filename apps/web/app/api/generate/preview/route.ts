import { NextResponse } from "next/server";
import { generateRequestSchema } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { planGeneration } from "@/lib/generation";

export const runtime = "nodejs";

/** The exact prompt, size, model and credit cost a request would use — nothing is written. */
export const POST = route(async (req) => {
  const user = await apiUser();
  // Field validation only: the preview is shown while the prompt is still being typed.
  const body = await parseBody(req, generateRequestSchema.innerType());
  await assertWorkspace(user, body.workspace_id, "viewer");
  const p = await planGeneration(body, user.id);
  return NextResponse.json({
    final_prompt: p.assembled.finalPrompt,
    negative_prompt: p.assembled.negativePrompt,
    sections: p.assembled.sections,
    credits: p.credits,
    num_outputs: p.numOutputs,
    width: p.size.width,
    height: p.size.height,
    size_label: p.size.label,
    model: p.model,
    reference_ids: p.refs,
    uses_taste: Boolean(p.tasteId),
    route: p.route,
    creativity: p.creativity,
    /** The most this can cost: the review's retry and extra candidates are never charged. */
    max_credits: p.maxCredits,
  });
});
