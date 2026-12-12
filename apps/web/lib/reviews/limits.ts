import "server-only";
import { serviceDb } from "../db";
import { RateLimitError } from "../rate-limit";

/** Rate limits for the public share pages, keyed by caller address (and link where it matters). */
export const REVIEW_LIMITS = {
  view: { limit: 90, windowSeconds: 60 },
  image: { limit: 600, windowSeconds: 60 },
  passcode: { limit: 8, windowSeconds: 600 },
  write: { limit: 40, windowSeconds: 600 },
} as const;

export async function reviewRateLimit(name: keyof typeof REVIEW_LIMITS, subject: string): Promise<void> {
  const { limit, windowSeconds } = REVIEW_LIMITS[name];
  const [r] = await serviceDb()<{ ok: boolean }[]>`select hit_rate_limit(${`review-${name}:${subject}`}, ${limit}, ${windowSeconds}) as ok`;
  if (!r?.ok) throw new RateLimitError(windowSeconds);
}

/** True at most once per window: used to send one notification email per link per ten minutes. */
export async function oncePer(key: string, windowSeconds: number): Promise<boolean> {
  const [r] = await serviceDb()<{ ok: boolean }[]>`select hit_rate_limit(${`once:${key}`}, 1, ${windowSeconds}) as ok`;
  return Boolean(r?.ok);
}
