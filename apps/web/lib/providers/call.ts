import "server-only";
import { serviceDb } from "../db";
import { env } from "../env";

export interface AiCallMeta {
  provider: string;
  model: string;
  operation: string;
  workspaceId?: string | null;
  timeoutMs?: number;
  retries?: number;
}

export class AiTimeoutError extends Error {
  constructor(op: string, ms: number) {
    super(`${op} timed out after ${ms}ms`);
  }
}

/** Errors that should not be retried (bad input, auth, refusals). */
export class AiPermanentError extends Error {}

function withTimeout<T>(p: (signal: AbortSignal) => Promise<T>, ms: number, op: string): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort();
      reject(new AiTimeoutError(op, ms));
    }, ms);
  });
  return Promise.race([p(ctrl.signal), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Every AI provider call goes through here: timeout, retries with backoff,
 * and a row in ai_cost_logs (duration, estimated USD cost, success).
 */
export async function aiCall<T>(
  meta: AiCallMeta,
  fn: (signal: AbortSignal) => Promise<{ result: T; costUsd: number }>,
): Promise<T> {
  const timeoutMs = meta.timeoutMs ?? env().AI_TIMEOUT_MS;
  const retries = meta.retries ?? 2;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const started = Date.now();
    try {
      const { result, costUsd } = await withTimeout(fn, timeoutMs, meta.operation);
      await logCost(meta, Date.now() - started, costUsd, true, null);
      return result;
    } catch (err) {
      lastErr = err;
      await logCost(meta, Date.now() - started, 0, false, err instanceof Error ? err.message : String(err));
      if (err instanceof AiPermanentError || attempt === retries) break;
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt + Math.random() * 250));
    }
  }
  throw lastErr;
}

async function logCost(meta: AiCallMeta, durationMs: number, costUsd: number, success: boolean, error: string | null) {
  try {
    await serviceDb()`
      insert into ai_cost_logs (workspace_id, provider, model, operation, duration_ms, cost_usd, success, error)
      values (${meta.workspaceId ?? null}, ${meta.provider}, ${meta.model}, ${meta.operation}, ${durationMs},
        ${costUsd}, ${success}, ${error ? error.slice(0, 500) : null})`;
  } catch (e) {
    console.error("[ai] failed to write cost log", e);
  }
}

/** Approximate list prices (USD) used for cost logging; override per deployment as needed. */
export const PRICES = {
  anthropicPerMTok: {
    "claude-opus-5-5": { input: 4, output: 20 },
    "claude-opus-4-8": { input: 5, output: 25 },
    "claude-sonnet-5-5": { input: 2, output: 10 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  } as Record<string, { input: number; output: number }>,
  falPerImage: {
    "fal-ai/nano-banana/edit": 0.039,
    "fal-ai/nano-banana": 0.039,
    "fal-ai/flux/schnell": 0.003,
    "fal-ai/flux-pro/v1/fill": 0.05,
    "fal-ai/bria/expand": 0.04,
    "fal-ai/birefnet": 0.002,
    "fal-ai/clarity-upscaler": 0.03,
  } as Record<string, number>,
  replicateClipPerCall: 0.0002,
};

export function anthropicCost(model: string, inputTokens: number, outputTokens: number): number {
  const p = PRICES.anthropicPerMTok[model] ?? { input: 4, output: 20 };
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}
