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
 *  5. A passive skip or view is never a dislike: passive signals cannot push a score below zero,
 *     and the skip weight is bounded (WEIGHT_BOUNDS) however a workspace configures the table.
 *  6. A signal someone excluded from learning counts for nothing.
 *
 * Weights are in points (the founder's table). A workspace may override them per profile.
 */
import type { SignalKind } from "./model";

export type SignalIntent = "intentional" | "passive";

/**
 * The default weight table, in points. These are the founder's numbers; a workspace can change
 * them per profile within WEIGHT_BOUNDS (Brand page, "How Atelier learns"). Kinds the founder's
 * table does not name follow the nearest one: an option not picked in a comparison is a weak
 * negative, disliking a part of an image mirrors liking one.
 */
export const SIGNAL_WEIGHTS: Record<SignalKind, { weight: number; intent: SignalIntent; label: string }> = {
  favourite: { weight: 5, intent: "intentional", label: "Favourite" },
  approve: { weight: 5, intent: "intentional", label: "Final approval" },
  quiz_pick: { weight: 3, intent: "intentional", label: "Quiz pick" },
  duel_win: { weight: 3, intent: "intentional", label: "Comparison pick" },
  region_like: { weight: 3, intent: "intentional", label: "Like a part of an image" },
  region_dislike: { weight: -3, intent: "intentional", label: "Dislike a part of an image" },
  quiz_reject: { weight: -1, intent: "intentional", label: "Quiz option not picked" },
  duel_loss: { weight: -1, intent: "intentional", label: "Comparison option not picked" },
  reject: { weight: -4, intent: "intentional", label: "Explicit rejection" },
  dislike: { weight: -5, intent: "intentional", label: "Explicit dislike" },
  export: { weight: 4, intent: "passive", label: "Export" },
  save: { weight: 3, intent: "passive", label: "Save to the library" },
  upload: { weight: 3, intent: "passive", label: "Upload" },
  edit_accept: { weight: 3, intent: "passive", label: "Keep an edit" },
  engage: { weight: 0.5, intent: "passive", label: "Extended engagement" },
  view: { weight: 0, intent: "passive", label: "Passive view" },
  skip: { weight: -0.1, intent: "passive", label: "Passive skip" },
};

/**
 * How far each weight may be moved. The bounds are what keep the rules true whatever a workspace
 * configures: a rejection stays negative, and a passive skip can never become a strong dislike.
 */
export const WEIGHT_BOUNDS: Record<SignalKind, [number, number]> = {
  favourite: [0, 10], approve: [0, 10], quiz_pick: [0, 10], duel_win: [0, 10], region_like: [0, 10],
  region_dislike: [-10, 0], quiz_reject: [-5, 0], duel_loss: [-5, 0], reject: [-10, -0.5], dislike: [-10, -0.5],
  export: [0, 10], save: [0, 10], upload: [0, 10], edit_accept: [0, 10],
  engage: [0, 1], view: [0, 0.5], skip: [-0.5, 0],
};

export type WeightTable = Record<SignalKind, number>;
export type WeightOverrides = Partial<Record<SignalKind, number>>;

/** The defaults with a workspace's overrides applied, each clamped to its bounds. Unknown keys are ignored. */
export function resolveWeights(overrides?: WeightOverrides | null): WeightTable {
  const out = {} as WeightTable;
  for (const k of Object.keys(SIGNAL_WEIGHTS) as SignalKind[]) {
    const o = overrides?.[k];
    const [lo, hi] = WEIGHT_BOUNDS[k];
    out[k] = typeof o === "number" && Number.isFinite(o) ? round(clamp(o, lo, hi)) : SIGNAL_WEIGHTS[k].weight;
  }
  return out;
}

/** The most that behaviour (save, export, kept edit, lingering) can add to one image: one export's worth, never more than a rejection takes away. */
export const PASSIVE_CAP = 4;
/** The most that passive skips can take away from one image. */
export const PASSIVE_FLOOR = -1;
/** Intentional signals on one image are clamped to this range so one image cannot dominate. */
export const INTENTIONAL_LIMIT = 12;
/** One approval, in points: the unit `signalBoost` measures in. */
export const APPROVAL_POINTS = 5;

const RATINGS = new Set<SignalKind>(["approve", "reject", "favourite", "dislike"]);
const NEGATIVE_RATINGS = new Set<SignalKind>(["reject", "dislike"]);

export interface SignalLike {
  kind: SignalKind;
  user_id?: string | null;
  created_at?: string | Date | null;
  /** Kept out of learning by someone (taste_signals.excluded): counts for nothing. */
  excluded?: boolean | null;
}

export interface SignalScore {
  /** Net score in points: negative means "treat as a counter-example". */
  score: number;
  intentional: number;
  /** Passive total after the cap and the floor (before rule 3 is applied). */
  passive: number;
  /** Someone's latest rating of this image is a rejection or a dislike. */
  rejected: boolean;
  count: number;
}

function time(s: SignalLike, index: number): number {
  const t = s.created_at ? new Date(s.created_at).getTime() : NaN;
  return Number.isFinite(t) ? t : index;
}

/**
 * One image's score from all of its signals (in any order), in points.
 * Rule 5: passive signals can pull a score down toward zero but never below it, so scrolling
 * past an image is never read as disliking it.
 */
export function scoreSignals(signals: SignalLike[], overrides?: WeightOverrides | null): SignalScore {
  const weights = overrides ? resolveWeights(overrides) : null;
  const w = (k: SignalKind) => (weights ? weights[k] : SIGNAL_WEIGHTS[k].weight);
  const latestRating = new Map<string, { kind: SignalKind; at: number }>();
  let other = 0;
  let passiveUp = 0;
  let passiveDown = 0;
  let count = 0;
  signals.forEach((s, i) => {
    const def = SIGNAL_WEIGHTS[s.kind];
    if (!def || s.excluded) return;
    count++;
    if (s.kind === "region_dislike") return;
    if (RATINGS.has(s.kind)) {
      const who = s.user_id ?? "someone";
      const at = time(s, i);
      const prev = latestRating.get(who);
      if (!prev || at >= prev.at) latestRating.set(who, { kind: s.kind, at });
    } else if (def.intent === "intentional") {
      other += w(s.kind);
    } else if (w(s.kind) >= 0) {
      passiveUp += w(s.kind);
    } else {
      passiveDown += w(s.kind);
    }
  });
  let ratings = 0;
  let rejected = false;
  for (const r of latestRating.values()) {
    ratings += w(r.kind);
    if (NEGATIVE_RATINGS.has(r.kind)) rejected = true;
  }
  const intentional = clamp(ratings + other, -INTENTIONAL_LIMIT, INTENTIONAL_LIMIT);
  const passive = Math.min(PASSIVE_CAP, passiveUp) + Math.max(PASSIVE_FLOOR, passiveDown);
  const score = round(rejected || intentional < 0 ? intentional : Math.max(0, intentional + passive));
  return { score, intentional: round(intentional), passive: round(passive), rejected, count };
}

/**
 * How a score (in points) scales an image's weight in a rebuild.
 *  - generated images only take part when their score is positive: an approval counts in full,
 *    an export alone counts a little less, two people approving counts double;
 *  - library images always take part at their base weight; signals beyond the save itself lift it by up to 50%.
 */
export function signalBoost(score: number, generated: boolean): number {
  if (generated) return score > 0 ? round(clamp(score / APPROVAL_POINTS, 0.4, 2)) : 0;
  return round(1 + 0.25 * clamp((score - SIGNAL_WEIGHTS.save.weight) / (APPROVAL_POINTS - 1), 0, 2));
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
  /** What the simple baseline (highest brand match) scored on the same picks, where it was recorded. */
  baseline?: { resolved: number; correct: number } | null;
  /** The earlier half of the picks against the later half; null below 2 x MIN_RESOLVED_PREDICTIONS. */
  trend?: { earlier: { resolved: number; correct: number }; recent: { resolved: number; correct: number } } | null;
  /** Which models made the predictions. */
  models?: { model_version: string; resolved: number; correct: number }[];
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
