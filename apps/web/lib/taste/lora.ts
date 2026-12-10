import "server-only";
import { serviceDb } from "../db";
import { env } from "../env";

/**
 * Placeholder for future per-brand LoRA training. OFF by default
 * (FEATURE_LORA_TRAINING). Hard rule: the dataset may only contain assets the
 * brand marked "we own this — allow AI training" (allow_ai_training = true,
 * licence owned/generated, active). Saved third-party images are never
 * eligible, and nothing is ever pooled across workspaces.
 */
export interface LoraTrainer {
  readonly enabled: boolean;
  eligibleAssetIds(workspaceId: string): Promise<string[]>;
  startTraining(workspaceId: string): Promise<{ jobId: string }>;
}

class PlaceholderLoraTrainer implements LoraTrainer {
  get enabled() {
    return env().FEATURE_LORA_TRAINING;
  }
  async eligibleAssetIds(workspaceId: string): Promise<string[]> {
    const rows = await serviceDb()<{ id: string }[]>`
      select id from assets
      where workspace_id = ${workspaceId} and allow_ai_training = true and status = 'active'
        and license in ('owned', 'generated') and origin not in ('extension', 'stock_openverse', 'stock_unsplash')`;
    return rows.map((r) => r.id);
  }
  async startTraining(workspaceId: string): Promise<{ jobId: string }> {
    if (!this.enabled) throw new Error("LoRA training is disabled (FEATURE_LORA_TRAINING=false)");
    const ids = await this.eligibleAssetIds(workspaceId);
    if (ids.length < 10) throw new Error("need at least 10 brand-owned images with AI training allowed");
    throw new Error("LoRA training provider not implemented yet");
  }
}

export const loraTrainer: LoraTrainer = new PlaceholderLoraTrainer();
