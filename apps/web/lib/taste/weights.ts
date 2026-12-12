/**
 * Taste core: the maths. Pure functions, no I/O, safe on the client. Unit tested in
 * tests/unit/taste-core.test.ts.
 *
 *   SIGNAL_WEIGHTS      the one table of what each signal is worth (intentional vs passive)
 *   scoreSignals(list)  one image's net score from its signals
 *   signalBoost(score)  how much that score scales the image's weight in a rebuild
 *   wilsonInterval      a 95% interval for "k right out of n"
 *   accuracySummary     the sentence the Brand page shows, or "not enough picks yet"
 *
 * Rules that the code below enforces:
 *  1. A rating can be changed: per person only their latest approve / reject / favourite counts.
 *  2. Passive signals (save, upload, export, accepted edit) add up to at most PASSIVE_CAP per image.
 *  3. Passive signals count for nothing while anyone's rejection stands, so behaviour can never
 *     outweigh an explicit "no".
 *  4. Disliking a part of an image is about that part: it informs the dimensions it was tagged
 *     with, and does not turn the whole image into a counter-example. Liking a part does count
 *     for the image.
 */
import type { SignalKind } from "./model";

export type SignalIntent = "intentional" | "passive";

export const SIGNAL_WEIGHTS: Record<SignalKind, { weight: number; intent: SignalIntent; label: string }> = {
  favourite: { weight: 1.5, intent: "intentional", label: "Favourite" },
  approve: { weight: 1.0, intent: "intentional", label: "Approve" },
  reject: { weight: -1.0, intent: "intentional", label: "Reject" },
  region_like: { weight: 1.0, intent: "intentional", label: "Like a part of an image" },
  region_dislike: { weight: -1.0, intent: "intentional", label: "Dislike a part of an image" },
  quiz_pick: { weight: 0.8, intent: "intentional", label: "Quiz pick" },
  duel_win: { weight: 0.8, intent: "intentional", label: "This-or-that pick" },
  quiz_reject: { weight: -0.4, intent: "intentional", label: "Quiz option not picked" },
  duel_loss: { weight: -0.4, intent: "intentional", label: "This-or-that option not picked" },
  export: { weight: 0.6, intent: "passive", label: "Export" },
  edit_accept: { weight: 0.5, intent: "passive", label: "Keep an edit" },
  save: { weight: 0.3, intent: "passive", label: "Save to the library" },
  upload: { weight: 0.3, intent: "passive", label: "Upload" },
};

/** The most that passive behaviour can add to one image. Smaller than one rejection on purpose. */
export const PASSIVE_CAP = 0.9;
/** Intentional signals on one image are clamped to this range so one image cannot dominate. */
export const INTENTIONAL_LIMIT = 3;

const RATINGS = new Set<SignalKind>(["approve", "reject", "favourite"]);

export interface SignalLike {
  kind: SignalKind;
  user_id?: string | null;
  created_at?: string | Date | null;
}

export interface SignalScore {
  /** Net score: negative means "treat as a counter-example". */
  score: number;
  intentional: number;
  /** Passive total after the cap (before rule 3 is applied). */
  passive: number;
  /** Someone's latest rating of this image is a rejection. */
  rejected: boolean;
  count: number;
}

function time(s: SignalLike, index: number): number {
  const t = s.created_at ? new Date(s.created_at).getTime() : NaN;
  return Number.isFinite(t) ? t : index;
}

/** One image's score from all of its signals (in any order). */
export function scoreSignals(signals: SignalLike[]): SignalScore {
  const latestRating = new Map<string, { kind: SignalKind; at: number }>();
  let other = 0;
  let passiveSum = 0;
  signals.forEach((s, i) => {
    const w = SIGNAL_WEIGHTS[s.kind];
    if (!w || s.kind === "region_dislike") return;
    if (RATINGS.has(s.kind)) {
      const who = s.user_id ?? "someone";
      const at = time(s, i);
      const prev = latestRating.get(who);
      if (!prev || at >= prev.at) latestRating.set(who, { kind: s.kind, at });
    } else if (w.intent === "intentional") {
      other += w.weight;
    } else {
      passiveSum += w.weight;
    }
  });
  let ratings = 0;
  let rejected = false;
  for (const r of latestRating.values()) {
    ratings += SIGNAL_WEIGHTS[r.kind].weight;
    if (r.kind === "reject") rejected = true;
  }
  const intentional = clamp(ratings + other, -INTENTIONAL_LIMIT, INTENTIONAL_LIMIT);
  const passive = Math.min(PASSIVE_CAP, passiveSum);
  const score = round(intentional + (rejected || intentional < 0 ? 0 : passive));
  return { score, intentional: round(intentional), passive: round(passive), rejected, count: signals.length };
}

/**
 * How a score scales an image's weight in a rebuild.
 *  - generated images only take part when their score is positive: an approval counts in full,
 *    an export alone counts a little, a favourite counts more;
 *  - library images always take part at their base weight; signals beyond the save itself lift it by up to 50%.
 */
export function signalBoost(score: number, generated: boolean): number {
  if (generated) return score > 0 ? round(clamp(score, 0.4, 2)) : 0;
  return round(1 + 0.25 * clamp(score - SIGNAL_WEIGHTS.save.weight, 0, 2));
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}
function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// ---------------------------------------------------------------------------
// Prediction accuracy
// ---------------------------------------------------------------------------

/** Below this many resolved predictions no percentage is shown. */
export const MIN_RESOLVED_PREDICTIONS = 10;

export interface Interval {
  low: number;
  high: number;
}

/** Wilson score interval for a proportion (95% by default). n = 0 gives the whole range. */
export function wilsonInterval(correct: number, n: number, z = 1.96): Interval {
  if (n <= 0) return { low: 0, high: 1 };
  const p = correct / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

export interface AccuracySummary {
  resolved: number;
  correct: number;
  /** Predictions still waiting for a pick. */
  pending: number;
  enough: boolean;
  /** Share predicted correctly, 0–1; null below the threshold. */
  rate: number | null;
  interval: Interval | null;
  /** Half the width of the interval in percentage points; null below the threshold. */
  margin: number | null;
  /** What guessing at random would have scored on the same predictions, 0–1. */
  chance: number | null;
  sentence: string;
}

export function accuracySummary(input: { resolved: number; correct: number; pending?: number; chance?: number | null }): AccuracySummary {
  const { resolved, correct } = input;
  const pending = input.pending ?? 0;
  if (resolved < MIN_RESOLVED_PREDICTIONS) {
    return { resolved, correct, pending, enough: false, rate: null, interval: null, margin: null, chance: null, sentence: `Not enough picks yet (${resolved})` };
  }
  const interval = wilsonInterval(correct, resolved);
  const rate = correct / resolved;
  const margin = Math.round(((interval.high - interval.low) / 2) * 100);
  return {
    resolved, correct, pending, enough: true, rate, interval, margin,
    chance: input.chance ?? null,
    sentence: `Predicted your pick ${correct} of ${resolved} times (${Math.round(rate * 100)}%, plus or minus ${margin})`,
  };
}
