import "server-only";
import { fal } from "@fal-ai/client";
import { env } from "../env";
import { colorLayoutVector, normalize } from "../image";
import { aiCall, AiPermanentError, PRICES } from "./call";

export const EMBEDDING_DIMS = 768;

export interface ImageInput {
  buffer: Buffer;
  mime: string;
  /** Publicly fetchable URL (signed); required by hosted providers. */
  url?: string;
}

export interface EmbeddingProvider {
  readonly name: string;
  readonly model: string;
  /** True when text and image vectors share a space (CLIP), enabling text→image search. */
  readonly supportsText: boolean;
  embedImage(input: ImageInput, workspaceId?: string | null): Promise<number[]>;
  embedText(text: string, workspaceId?: string | null): Promise<number[] | null>;
}

function check(v: unknown): number[] {
  if (!Array.isArray(v) || v.length !== EMBEDDING_DIMS || !v.every((x) => typeof x === "number")) {
    throw new AiPermanentError(`embedding must be ${EMBEDDING_DIMS} numbers`);
  }
  return normalize(v as number[]);
}

/** Dev provider: 16×16 Lab colour-layout vector (768 dims). Meaningful for "find similar" by look. */
class LocalEmbedding implements EmbeddingProvider {
  name = "local";
  model = "color-layout-16x16-lab";
  supportsText = false;
  async embedImage(input: ImageInput, workspaceId?: string | null) {
    return aiCall({ provider: this.name, model: this.model, operation: "embed_image", workspaceId, retries: 0 }, async () => ({
      result: check(await colorLayoutVector(input.buffer)),
      costUsd: 0,
    }));
  }
  async embedText() {
    return null;
  }
}

/** Replicate CLIP ViT-L/14 (768-dim, shared text/image space). */
class ReplicateClip implements EmbeddingProvider {
  name = "replicate";
  model = "andreasjansson/clip-features";
  supportsText = true;
  private async run(inputs: string, op: string, workspaceId?: string | null): Promise<number[]> {
    const token = env().REPLICATE_API_TOKEN;
    if (!token) throw new AiPermanentError("REPLICATE_API_TOKEN missing");
    return aiCall({ provider: this.name, model: this.model, operation: op, workspaceId }, async (signal) => {
      const res = await fetch("https://api.replicate.com/v1/predictions", {
        method: "POST",
        signal,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Prefer: "wait=60" },
        body: JSON.stringify({ version: env().REPLICATE_CLIP_VERSION, input: { inputs } }),
      });
      if (res.status >= 400 && res.status < 500 && res.status !== 429) throw new AiPermanentError(`replicate ${res.status}`);
      if (!res.ok) throw new Error(`replicate ${res.status}`);
      const body = (await res.json()) as { status: string; output?: { embedding: number[] }[]; error?: string };
      if (body.status !== "succeeded" || !body.output?.[0]) throw new Error(`replicate prediction ${body.status}: ${body.error ?? ""}`);
      return { result: check(body.output[0].embedding), costUsd: PRICES.replicateClipPerCall };
    });
  }
  async embedImage(input: ImageInput, workspaceId?: string | null) {
    if (!input.url) throw new AiPermanentError("replicate embedding needs a public image URL");
    return this.run(input.url, "embed_image", workspaceId);
  }
  async embedText(text: string, workspaceId?: string | null) {
    return this.run(text.replace(/\n/g, " ").slice(0, 300), "embed_text", workspaceId);
  }
}

/** fal-hosted CLIP-style endpoint (model id via FAL_EMBED_MODEL). */
class FalClip implements EmbeddingProvider {
  name = "fal";
  supportsText = true;
  get model() {
    return env().FAL_EMBED_MODEL;
  }
  private async run(input: Record<string, unknown>, op: string, workspaceId?: string | null) {
    fal.config({ credentials: env().FAL_KEY });
    return aiCall({ provider: this.name, model: this.model, operation: op, workspaceId }, async () => {
      const r = await fal.subscribe(this.model, { input });
      const data = r.data as { embedding?: number[]; embeddings?: number[][] };
      return { result: check(data.embedding ?? data.embeddings?.[0]), costUsd: 0.0005 };
    });
  }
  async embedImage(input: ImageInput, workspaceId?: string | null) {
    fal.config({ credentials: env().FAL_KEY });
    const url = input.url ?? (await fal.storage.upload(new Blob([new Uint8Array(input.buffer)], { type: input.mime })));
    return this.run({ image_url: url }, "embed_image", workspaceId);
  }
  async embedText(text: string, workspaceId?: string | null) {
    return this.run({ text }, "embed_text", workspaceId);
  }
}

let provider: EmbeddingProvider | null = null;
export function embeddingProvider(): EmbeddingProvider {
  if (provider) return provider;
  const p = env().embeddingProvider;
  provider = p === "replicate" ? new ReplicateClip() : p === "fal" ? new FalClip() : new LocalEmbedding();
  return provider;
}
