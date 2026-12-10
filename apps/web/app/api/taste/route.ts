import { NextResponse } from "next/server";
import { z } from "zod";
import { tasteEditSchema, uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { tasteOverview } from "@/lib/taste/api";
import { editTaste, restoreTaste } from "@/lib/taste/rebuild";
import { enqueue } from "@/lib/jobs";
import { workspaceSeedMeter } from "@/lib/concierge";
import { audit } from "@/lib/audit";
import { loraTrainer } from "@/lib/taste/lora";

export const runtime = "nodejs";

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id") ?? "";
  await assertWorkspace(user, workspaceId, "viewer");
  const [overview, seed] = await Promise.all([tasteOverview(user.id, workspaceId), workspaceSeedMeter(workspaceId)]);
  return NextResponse.json({ ...overview, seed });
});

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("rebuild"), workspace_id: uuid }),
  z.object({ action: z.literal("restore"), workspace_id: uuid, profile_id: uuid }),
  z.object({ action: z.literal("train_lora"), workspace_id: uuid }),
]);

/** Rebuild now (forced, queued), restore an older version, or start LoRA training (flagged placeholder). */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, actionSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  if (body.action === "rebuild") {
    const jobId = await enqueue("rebuildTaste", { workspaceId: body.workspace_id, reason: "manual", force: true }, body.workspace_id);
    await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.rebuild" });
    return NextResponse.json({ job_id: jobId }, { status: 202 });
  }
  if (body.action === "restore") {
    const id = await restoreTaste(body.workspace_id, user.id, body.profile_id);
    await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.restore", targetId: body.profile_id });
    return NextResponse.json({ id });
  }
  if (!loraTrainer.enabled) throw badRequest("LoRA training is not enabled for this deployment");
  try {
    return NextResponse.json(await loraTrainer.startTraining(body.workspace_id));
  } catch (e) {
    throw badRequest(e instanceof Error ? e.message : "LoRA training failed");
  }
});

/** Manual edit of brief/palette/mood → new version (source = edit). */
export const PATCH = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, tasteEditSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  const id = await editTaste(body.workspace_id, user.id, body).catch((e: unknown) => {
    throw badRequest(e instanceof Error ? e.message : "Edit failed");
  });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.edit", targetId: id });
  return NextResponse.json({ id });
});
