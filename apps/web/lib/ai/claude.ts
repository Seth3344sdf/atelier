import "server-only";
/**
 * One way to ask Claude for validated JSON, shared by every feature.
 *
 *  - `claudeStructured` is the raw call: structured output, Zod validation, one corrective retry,
 *    the server-side refusal fallback, a timeout, and a row in ai_cost_logs (via aiCall).
 *  - `claudeJson` is the same with the app's default client and model.
 *  - `claudeJsonOr` is what features should normally use: it returns Claude's answer when Claude is
 *    configured and the call works, otherwise the feature's own deterministic fallback, and says
 *    which one it was so the UI can label a basic result honestly.
 *
 * Every Claude-backed feature must have such a fallback: the app has to work without a key, and
 * the test suites run with LLM_PROVIDER=local so they never spend money.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { ZodType, ZodTypeDef } from "zod";
import { env } from "../env";
import { aiCall, AiPermanentError, anthropicCost } from "../providers/call";

export type ClaudeBlock = Anthropic.Beta.BetaContentBlockParam;
export interface ClaudeImageInput {
  data: string;
  media_type: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
}

export interface ClaudeJsonOptions<T> {
  /** Name in ai_cost_logs, e.g. "director_routes". */
  operation: string;
  workspaceId?: string | null;
  system: string;
  /** A plain string, or blocks (text and images). */
  content: string | ClaudeBlock[];
  /** JSON Schema for the answer: every object needs additionalProperties:false and all keys required. */
  jsonSchema: Record<string, unknown>;
  zod: ZodType<T, ZodTypeDef, unknown>;
  effort?: "low" | "medium" | "high";
  maxTokens?: number;
  timeoutMs?: number;
}

let shared: Anthropic | null = null;
function defaultClient(): Anthropic {
  shared ??= new Anthropic({ apiKey: env().ANTHROPIC_API_KEY, maxRetries: 0 });
  return shared;
}

/** Is Claude configured for this server? False with LLM_PROVIDER=local or no key. */
export function claudeReady(): boolean {
  const e = env();
  return e.llmProvider === "anthropic" && Boolean(e.ANTHROPIC_API_KEY);
}

/** An image block for `content`. Use `toClaudeImage` / `loadClaudeImages` (lib/taste/harness) to make the input. */
export function imageBlock(image: ClaudeImageInput): ClaudeBlock {
  return { type: "image", source: { type: "base64", media_type: image.media_type, data: image.data } };
}
export const textBlock = (text: string): ClaudeBlock => ({ type: "text", text });

export async function claudeStructured<T>(opts: ClaudeJsonOptions<T> & { client: Anthropic; model: string }): Promise<T> {
  const first: ClaudeBlock[] = typeof opts.content === "string" ? [textBlock(opts.content)] : opts.content;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: first }];
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await aiCall(
      { provider: "anthropic", model: opts.model, operation: opts.operation, workspaceId: opts.workspaceId, timeoutMs: opts.timeoutMs },
      async (signal) => {
        const r = await opts.client.beta.messages.create(
          {
            model: opts.model,
            max_tokens: opts.maxTokens ?? 4000,
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            system: opts.system,
            output_config: { effort: opts.effort ?? "medium", format: { type: "json_schema", schema: opts.jsonSchema } },
            messages,
          },
          { signal },
        );
        return { result: r, costUsd: anthropicCost(r.model, r.usage.input_tokens, r.usage.output_tokens) };
      },
    );
    if (res.stop_reason === "refusal") throw new AiPermanentError("model declined the request");
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    let problem: string;
    try {
      const parsed = opts.zod.safeParse(JSON.parse(text));
      if (parsed.success) return parsed.data;
      problem = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    } catch {
      problem = "response was not valid JSON";
    }
    messages.push({ role: "assistant", content: text || "(empty)" });
    messages.push({ role: "user", content: `That output was invalid (${problem}). Return corrected JSON only.` });
  }
  throw new AiPermanentError(`${opts.operation}: invalid structured output after retry`);
}

/** Validated JSON from Claude with the app's client and model. Throws when Claude is not configured. */
export function claudeJson<T>(opts: ClaudeJsonOptions<T> & { client?: Anthropic }): Promise<T> {
  if (!opts.client && !claudeReady()) throw new AiPermanentError("Claude is not configured");
  return claudeStructured({ ...opts, client: opts.client ?? defaultClient(), model: env().ANTHROPIC_MODEL });
}

/**
 * Claude's answer, or the feature's own fallback when Claude is not configured or the call fails.
 * `source` tells the caller which it got ("claude" | "local").
 */
export async function claudeJsonOr<T>(
  opts: ClaudeJsonOptions<T> & { client?: Anthropic },
  fallback: () => T | Promise<T>,
): Promise<{ value: T; source: "claude" | "local" }> {
  if (opts.client || claudeReady()) {
    try {
      return { value: await claudeJson(opts), source: "claude" };
    } catch (err) {
      console.warn(`[claude] ${opts.operation} failed, using the local fallback:`, err instanceof Error ? err.message : err);
    }
  }
  return { value: await fallback(), source: "local" };
}
