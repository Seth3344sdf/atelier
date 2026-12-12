/**
 * Creative fatigue (pure). The rule, in words (also shown next to the chart):
 *
 *   Compare the click-through rate of the creative's latest 7 delivery days with its own first
 *   7 delivery days. It is "fatigued" when the latest CTR is at least 25% lower and the drop is
 *   larger than chance would explain (two-proportion z-test, p < 0.05). A drop of 15-25%, or a
 *   25% drop that is not yet statistically clear, is "watch". Nothing is flagged unless the
 *   creative has at least 14 delivery days and 1,000 impressions in each window. Where the source
 *   reports frequency, a rise of 25% or more between the windows is shown as supporting evidence.
 */
import { twoProportionZ } from "./stats";

export const FATIGUE = { windowDays: 7, minDays: 14, minImpressions: 1000, fatiguedDrop: 0.25, watchDrop: 0.15, frequencyRise: 0.25 } as const;

export const FATIGUE_RULE =
  "Fatigued: click-through rate over the latest 7 delivery days is at least 25% below the creative's own first 7 days, and the drop is statistically clear (p < 0.05). " +
  "Watch: a 15-25% drop, or a larger one that is not yet clear. Needs 14 delivery days and 1,000 impressions in each window. Rising frequency (25% or more) is shown as supporting evidence when the source reports it.";

export interface DayPoint {
  day: string;
  impressions: number;
  clicks: number;
  frequency: number | null;
  spend?: number;
  conversions?: number;
}

export interface Fatigue {
  status: "not_enough_data" | "healthy" | "watch" | "fatigued";
  /** Plain-language explanation with the numbers used. */
  reason: string;
  baseline: { ctr: number; impressions: number; from: string; to: string } | null;
  recent: { ctr: number; impressions: number; from: string; to: string } | null;
  /** Relative change of recent vs baseline CTR (-0.3 = 30% lower). */
  change: number | null;
  p: number | null;
  frequency: { baseline: number; recent: number; rising: boolean } | null;
  deliveryDays: number;
}

const pct = (v: number) => `${(v * 100).toFixed(2)}%`;

export function detectFatigue(series: DayPoint[]): Fatigue {
  const days = series.filter((d) => d.impressions > 0).sort((a, b) => a.day.localeCompare(b.day));
  const none = (reason: string): Fatigue => ({ status: "not_enough_data", reason, baseline: null, recent: null, change: null, p: null, frequency: null, deliveryDays: days.length });
  if (days.length < FATIGUE.minDays) return none(`Needs ${FATIGUE.minDays} days with delivery; this creative has ${days.length}.`);
  const first = days.slice(0, FATIGUE.windowDays);
  const last = days.slice(-FATIGUE.windowDays);
  const sum = (xs: DayPoint[], f: (d: DayPoint) => number) => xs.reduce((s, d) => s + f(d), 0);
  const bi = sum(first, (d) => d.impressions);
  const ri = sum(last, (d) => d.impressions);
  if (bi < FATIGUE.minImpressions || ri < FATIGUE.minImpressions) {
    return none(`Needs ${FATIGUE.minImpressions.toLocaleString("en-US")} impressions in each 7-day window; first week has ${bi.toLocaleString("en-US")}, latest has ${ri.toLocaleString("en-US")}.`);
  }
  const bc = sum(first, (d) => d.clicks);
  const rc = sum(last, (d) => d.clicks);
  const baseline = { ctr: bc / bi, impressions: bi, from: first[0]!.day, to: first.at(-1)!.day };
  const recent = { ctr: rc / ri, impressions: ri, from: last[0]!.day, to: last.at(-1)!.day };
  if (!(baseline.ctr > 0)) return { ...none("No clicks in the first week, so there is no baseline to compare with."), baseline, recent };
  const change = recent.ctr / baseline.ctr - 1;
  const p = twoProportionZ(rc, ri, bc, bi)?.p ?? null;

  const freq = (xs: DayPoint[]) => {
    const withF = xs.filter((d) => d.frequency !== null);
    if (withF.length < Math.ceil(xs.length / 2)) return null;
    const w = sum(withF, (d) => d.impressions);
    return w > 0 ? sum(withF, (d) => (d.frequency ?? 0) * d.impressions) / w : null;
  };
  const bf = freq(first);
  const rf = freq(last);
  const frequency = bf !== null && rf !== null && bf > 0 ? { baseline: bf, recent: rf, rising: rf / bf - 1 >= FATIGUE.frequencyRise } : null;

  const drop = -change;
  const clear = p !== null && p < 0.05;
  let status: Fatigue["status"] = "healthy";
  if (drop >= FATIGUE.fatiguedDrop && clear) status = "fatigued";
  else if (drop >= FATIGUE.watchDrop) status = "watch";
  const cmp = `CTR ${pct(recent.ctr)} over the latest 7 days against ${pct(baseline.ctr)} in its first 7 (${change >= 0 ? "+" : ""}${(change * 100).toFixed(0)}%; ${ri.toLocaleString("en-US")} and ${bi.toLocaleString("en-US")} impressions)`;
  const f = frequency ? ` Frequency went from ${frequency.baseline.toFixed(2)} to ${frequency.recent.toFixed(2)}${frequency.rising ? ", which supports fatigue" : ""}.` : "";
  const reason =
    status === "fatigued" ? `${cmp}. The drop is statistically clear (p ${p! < 0.001 ? "< 0.001" : `= ${p!.toFixed(3)}`}).${f}`
    : status === "watch" ? `${cmp}. ${clear ? "A clear but smaller drop" : "Not yet statistically clear"}; keep an eye on it.${f}`
    : `${cmp}. No meaningful drop.${f}`;
  return { status, reason, baseline, recent, change, p, frequency, deliveryDays: days.length };
}
