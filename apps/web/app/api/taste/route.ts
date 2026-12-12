import { NextResponse } from "next/server";
import { z } from "zod";
import { tasteEditSchema, uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { tasteOverview } from "@/lib/taste/api";
import { editTaste, editTasteRule, rebuildTaste, restoreTaste } from "@/lib/taste/rebuild";
import { resolveTrack, setLearningPaused, setTrackLocks } from "@/lib/taste/tracks";
import { setLock } from "@/lib/taste/locks";
import { DIMENSIONS, MAX_RULE_LENGTH } from "@/lib/taste/model";
import { enqueue } from "@/lib/jobs";
import { workspaceSeedMeter } from "@/lib/concierge";
import { audit } from "@/lib/audit";
import { loraTrainer } from "@/lib/taste/lora";

export const runtime = "nodejs";
export const maxDuration = 300;

/** The Brand page for one taste profile (`track_id`; the default brand profile when absent). */
export const GET = route(async (req) => {
  const user = await apiUser();
  const params = new URL(req.url).searchParams;
  const workspaceId = params.get("workspace_id") ?? "";
  await assertWorkspace(user, workspaceId, "viewer");
  const trackId = params.get("track_id");
  if (trackId && !uuid.safeParse(trackId).success) throw badRequest("track_id is not valid");
  const [overview, seed] = await Promise.all([tasteOverview(user.id, workspaceId, trackId), workspaceSeedMeter(workspaceId)]);
  return NextResponse.json({ ...overview, seed });
});

const dimension = z.enum(DIMENSIONS);
const lockTarget = z.discriminatedUnion("type", [
  z.object({ type: z.literal("dimension"), dimension }),
  z.object({ type: z.literal("rule"), dimension, text: z.string().trim().min(1).max(MAX_RULE_LENGTH) }),
  z.object({ type: z.literal("color"), hex: z.string().regex(/^#[0-9a-fA-F]{6}$/) }),
]);
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("rebuild"), workspace_id: uuid, track_id: uuid.optional() }),
  z.object({ action: z.literal("restore"), workspace_id: uuid, profile_id: uuid }),
  z.object({ action: z.literal("train_lora"), workspace_id: uuid }),
  z.object({ action: z.literal("lock"), workspace_id: uuid, track_id: uuid.optional(), target: lockTarget, locked: z.boolean() }),
  z.object({ action: z.literal("pause"), workspace_id: uuid, track_id: uuid.optional(), paused: z.boolean() }),
]);

/**
 * Rebuild now, restore an older version, lock or unlock a preference, pause learning,
 * or start LoRA training (flagged placeholder).
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, actionSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  if (body.action === "rebuild") {
    const track = await resolveTrack(body.workspace_id, body.track_id, user.id);
    await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.rebuild", targetType: "taste_track", targetId: track.id });
    if (track.is_default) {
      const jobId = await enqueue("rebuildTaste", { workspaceId: body.workspace_id, reason: "manual", force: true }, body.workspace_id);
      return NextResponse.json({ job_id: jobId }, { status: 202 });
    }
    // Other profiles are small (they learn only from their own signals), so they rebuild within the request.
    const id = await rebuildTaste(body.workspace_id, { force: true, reason: "manual", trackId: track.id });
    if (!id) throw badRequest("This profile has nothing to learn from yet. Rate or favourite images made with it, or mark what you like on an image.");
    return NextResponse.json({ id });
  }
  if (body.action === "restore") {
    const id = await restoreTaste(body.workspace_id, user.id, body.profile_id).catch((e: unknown) => {
      throw badRequest(e instanceof Error ? e.message : "Restore failed");
    });
    await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.restore", targetId: body.profile_id });
    return NextResponse.json({ id });
  }
  if (body.action === "lock") {
    const track = await resolveTrack(body.workspace_id, body.track_id, user.id);
    const updated = await setTrackLocks({ workspaceId: body.workspace_id, trackId: track.id, userId: user.id, locks: setLock(track.locks, body.target, body.locked) });
    await audit({ workspaceId: body.workspace_id, actorId: user.id, action: body.locked ? "taste.lock" : "taste.unlock", targetType: "taste_track", targetId: track.id, meta: { target: body.target } });
    return NextResponse.json({ locks: updated.locks });
  }
  if (body.action === "pause") {
    const track = await resolveTrack(body.workspace_id, body.track_id, user.id);
    const updated = await setLearningPaused({ workspaceId: body.workspace_id, trackId: track.id, userId: user.id, paused: body.paused });
    await audit({ workspaceId: body.workspace_id, actorId: user.id, action: body.paused ? "taste.pause" : "taste.resume", targetType: "taste_track", targetId: track.id });
    return NextResponse.json({ learning_paused: updated.learning_paused });
  }
  if (!loraTrainer.enabled) throw badRequest("LoRA training is not enabled for this deployment");
  try {
    return NextResponse.json(await loraTrainer.startTraining(body.workspace_id));
  } catch (e) {
    throw badRequest(e instanceof Error ? e.message : "LoRA training failed");
  }
});

const ruleEdit = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), dimension, text: z.string().max(MAX_RULE_LENGTH + 20) }),
  z.object({ op: z.literal("edit"), dimension, index: z.number().int().min(0).max(50), text: z.string().max(MAX_RULE_LENGTH + 20) }),
  z.object({ op: z.literal("remove"), dimension, index: z.number().int().min(0).max(50) }),
]);
const patchSchema = z.union([
  z.object({ workspace_id: uuid, track_id: uuid.optional(), rule: ruleEdit }),
  tasteEditSchema.extend({ track_id: uuid.optional() }),
]);

/** Manual edit → new version (source = edit): the brief, palette and mood, or one rule of a dimension. */
export const PATCH = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, patchSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  if ("rule" in body) {
    const r = await editTasteRule(body.workspace_id, user.id, body.track_id, body.rule);
    await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.edit_rule", targetId: r.id, meta: { dimension: body.rule.dimension, op: body.rule.op } });
    return NextResponse.json(r);
  }
  const id = await editTaste(body.workspace_id, user.id, body, body.track_id).catch((e: unknown) => {
    throw badRequest(e instanceof Error ? e.message : "Edit failed");
  });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "taste.edit", targetId: id });
  return NextResponse.json({ id });
});
