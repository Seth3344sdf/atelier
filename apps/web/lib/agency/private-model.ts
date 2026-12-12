import "server-only";
/**
 * Dedicated private models. Training itself stays a scaffold behind FEATURE_LORA_TRAINING
 * (`lib/taste/lora.ts`): nothing is trained here. This records that a workspace asked, and shows
 * how many images would be eligible. Eligible means exactly: active, licence owned or generated,
 * and marked "allow AI training" by the brand. Saved web images and stock are never eligible, and
 * nothing is pooled across workspaces.
 */
import { asUser } from "../db";
import { env } from "../env";
import { audit } from "../audit";
import { loraTrainer } from "../taste/lora";

export const PRIVATE_MODEL_MIN_IMAGES = 10;

export async function privateModelStatus(userId: string, workspaceId: string) {
  const eligible = (await loraTrainer.eligibleAssetIds(workspaceId)).length;
  const requests = await asUser(userId, (tx) => tx<{ id: string; note: string | null; status: string; owned_training_assets: number; created_at: Date }[]>`
    select id, note, status, owned_training_assets, created_at from private_model_requests where workspace_id = ${workspaceId} order by created_at desc limit 5`);
  return { training_enabled: env().FEATURE_LORA_TRAINING, eligible_images: eligible, minimum_images: PRIVATE_MODEL_MIN_IMAGES, requests };
}

export async function requestPrivateModel(userId: string, workspaceId: string, note?: string | null): Promise<{ id: string }> {
  const eligible = (await loraTrainer.eligibleAssetIds(workspaceId)).length;
  const [row] = await asUser(userId, (tx) => tx<{ id: string }[]>`
    insert into private_model_requests (workspace_id, user_id, note, owned_training_assets)
    values (${workspaceId}, ${userId}, ${note?.trim().slice(0, 1000) || null}, ${eligible}) returning id`);
  await audit({ workspaceId, actorId: userId, action: "private_model.requested", targetType: "private_model_request", targetId: row!.id, meta: { eligible_images: eligible } });
  return { id: row!.id };
}
