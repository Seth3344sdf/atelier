import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser } from "@/lib/db";
import { enqueue, drain } from "@/lib/jobs";
import { env } from "@/lib/env";
import { onboardingStatus } from "@/lib/onboarding";
import { generateStarterPack } from "@/lib/concierge";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

const uuid = z.string().uuid();

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  if (env().jobsDriver === "inline") void drain();
  return NextResponse.json(await onboardingStatus(user.id, workspaceId));
});

/** Move between steps (resumable) or mark onboarding complete. Owner only (RLS). */
export const PATCH = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, z.object({ workspace_id: uuid, step: z.number().int().min(1).max(7).optional(), complete: z.boolean().optional() }));
  await assertWorkspace(user, body.workspace_id, "owner");
  await asUser(user.id, async (tx) => {
    if (body.step) await tx`update workspaces set onboarding_step = ${body.step} where id = ${body.workspace_id}`;
    if (body.complete) await tx`update workspaces set onboarding_completed_at = coalesce(onboarding_completed_at, now()) where id = ${body.workspace_id}`;
  });
  if (body.complete) await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "onboarding.completed" });
  return NextResponse.json({ ok: true });
});

/** Step 7 actions: build the taste profile, then generate the starter ad pack (8, credits granted). */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, z.object({ workspace_id: uuid, action: z.enum(["build_taste", "starter_pack"]) }));
  await assertWorkspace(user, body.workspace_id, "owner");
  if (body.action === "build_taste") {
    const jobId = await enqueue("rebuildTaste", { workspaceId: body.workspace_id, reason: "onboarding", force: true }, body.workspace_id);
    return NextResponse.json({ job_id: jobId }, { status: 202 });
  }
  const generationId = await generateStarterPack(body.workspace_id, user.id, "starter_pack:onboarding");
  return NextResponse.json({ generation_id: generationId }, { status: 202 });
});
