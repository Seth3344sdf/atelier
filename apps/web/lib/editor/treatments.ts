import "server-only";
/**
 * Treatments (D19): a saved chain of operations (instructions, light, restyle, grade, text) that
 * can be applied to other images. Applying one is an ordinary edit per image: one image-model call
 * at most (1 credit), local steps free; the result is a new version of that image.
 */
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { asUser } from "../db";
import { badRequest, notFound } from "../http";
import { editOpsSchema, opsCredits, opsLabel, treatmentOps, type EditOp } from "./ops";
import { opsChain } from "./versions";
import { startEdit, type EditResult } from "./edit";

export const saveTreatmentSchema = z.object({ workspace_id: uuid, name: z.string().trim().min(1).max(80), asset_id: uuid, taste_track_id: uuid.nullable().optional() });

export interface Treatment { id: string; name: string; ops: EditOp[]; taste_track_id: string | null; created_at: Date; credits_per_image: number; summary: string }

const view = (r: Omit<Treatment, "credits_per_image" | "summary">): Treatment => ({ ...r, credits_per_image: opsCredits(r.ops), summary: r.ops.map((o) => opsLabel([o])).join(" → ") });

export async function listTreatments(userId: string, workspaceId: string): Promise<Treatment[]> {
  const rows = await asUser(userId, (tx) => tx<Omit<Treatment, "credits_per_image" | "summary">[]>`
    select id, name, ops, taste_track_id, created_at from edit_treatments where workspace_id = ${workspaceId} order by created_at desc limit 50`);
  return rows.map(view);
}

/** Save the steps that led to this version as a treatment. */
export async function saveTreatment(userId: string, input: z.infer<typeof saveTreatmentSchema>): Promise<Treatment> {
  const ops = treatmentOps(await opsChain(input.workspace_id, input.asset_id));
  if (ops.length === 0) throw badRequest("This version has no steps that can be repeated on another image. Selections, expands and upscales are left out.");
  const parsed = editOpsSchema.parse(ops);
  const [row] = await asUser(userId, (tx) => tx<Omit<Treatment, "credits_per_image" | "summary">[]>`
    insert into edit_treatments (workspace_id, name, ops, taste_track_id, created_by)
    values (${input.workspace_id}, ${input.name}, ${tx.json(parsed as never)}, ${input.taste_track_id ?? null}, ${userId})
    returning id, name, ops, taste_track_id, created_at`);
  return view(row!);
}

export async function deleteTreatment(userId: string, workspaceId: string, id: string): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`delete from edit_treatments where id = ${id} and workspace_id = ${workspaceId} returning id`);
  if (rows.length === 0) throw notFound("Treatment not found");
}

export async function applyTreatment(userId: string, input: { workspaceId: string; treatmentId: string; assetId: string; idempotencyKey?: string }): Promise<EditResult> {
  const [t] = await asUser(userId, (tx) => tx<{ id: string; ops: EditOp[]; taste_track_id: string | null }[]>`
    select id, ops, taste_track_id from edit_treatments where id = ${input.treatmentId} and workspace_id = ${input.workspaceId}`);
  if (!t) throw notFound("Treatment not found");
  return startEdit(userId, { workspace_id: input.workspaceId, asset_id: input.assetId, ops: editOpsSchema.parse(t.ops), taste_track_id: t.taste_track_id, treatment_id: t.id, idempotency_key: input.idempotencyKey });
}
