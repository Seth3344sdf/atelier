/** Small statistics used across the performance pages (pure). Each function says what it assumes. */

/** Standard normal cumulative distribution (Abramowitz-Stegun 7.1.26; error below 1e-7). */
export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/** Two-sided two-proportion z-test with a pooled variance. x = successes, n = trials. */
export function twoProportionZ(x1: number, n1: number, x2: number, n2: number): { z: number; p: number } | null {
  if (n1 <= 0 || n2 <= 0) return null;
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const pooled = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (!(se > 0)) return null;
  const z = (p1 - p2) / se;
  return { z, p: 2 * (1 - normalCdf(Math.abs(z))) };
}

/** Wilson score interval for a proportion (95% by default). */
export function wilson(x: number, n: number, z = 1.96): { low: number; high: number } | null {
  if (n <= 0) return null;
  const p = x / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/**
 * Trials needed in EACH variant to detect a relative change in a rate.
 * Two-sided alpha 0.05 (z 1.96) and 80% power (z 0.84), the usual planning defaults.
 */
export function sampleSizePerVariant(baseRate: number, relativeLift: number): number | null {
  if (!(baseRate > 0 && baseRate < 1) || !(relativeLift > 0)) return null;
  const p2 = Math.min(0.999999, baseRate * (1 + relativeLift));
  const zA = 1.96;
  const zB = 0.8416;
  const pBar = (baseRate + p2) / 2;
  const n = (zA * Math.sqrt(2 * pBar * (1 - pBar)) + zB * Math.sqrt(baseRate * (1 - baseRate) + p2 * (1 - p2))) ** 2 / (p2 - baseRate) ** 2;
  return Math.ceil(n);
}

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Linear-interpolated quantile, q in [0, 1]. */
export function quantile(xs: number[], q: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * Math.max(0, Math.min(1, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}
