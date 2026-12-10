import "server-only";
import { serviceDb } from "./db";

export const LIMITS = {
  default: { limit: 120, windowSeconds: 60 },
  upload: { limit: 120, windowSeconds: 60 },
  extensionSave: { limit: 60, windowSeconds: 60 },
  generate: { limit: 20, windowSeconds: 60 },
  export: { limit: 20, windowSeconds: 60 },
  auth: { limit: 8, windowSeconds: 600 },
  dmca: { limit: 5, windowSeconds: 3600 },
  stock: { limit: 60, windowSeconds: 60 },
  import: { limit: 10, windowSeconds: 600 },
  invite: { limit: 20, windowSeconds: 3600 },
} as const;
export type LimitName = keyof typeof LIMITS;

export class RateLimitError extends Error {
  constructor(public retryAfterSeconds: number) {
    super("rate_limited");
  }
}

/** Fixed-window rate limit stored in Postgres (works across serverless instances). */
export async function rateLimit(name: LimitName, subject: string): Promise<void> {
  const { limit, windowSeconds } = LIMITS[name];
  const [r] = await serviceDb()<{ ok: boolean }[]>`select hit_rate_limit(${`${name}:${subject}`}, ${limit}, ${windowSeconds}) as ok`;
  if (!r?.ok) throw new RateLimitError(windowSeconds);
}
