/**
 * The adaptive this-or-that quiz: pure functions, no I/O.
 *
 * Model. A person's preference is a weight per axis. We keep a belief about each weight: a mean
 * and a variance (prior mean 0, variance 1). The chance of picking the left image of a pair is
 * sigmoid(GAIN * sum(mean[a] * (left[a] - right[a]))). Each answer updates the belief with one
 * step of diagonal online logistic regression (assumed-density filtering): axes the pair differs
 * on move, and their variance shrinks.
 *
 * Choosing the next pair. A fixed plan (QUIZ_PLAN) mixes five strategies:
 *   contrast  two images far apart on many axes: a quick first read
 *   isolate   the most uncertain axis differs, everything else is matched (attribute isolation)
 *   explore   the pair with the most expected information over all axes
 *   confirm   a pair the model is fairly sure about on its strongest axis: tests what it learned
 *   holdout   a random unseen pair. The answer is NEVER used for learning; it only measures
 *             whether the model predicted it. Accuracy is reported from these pairs alone.
 * From the second question on, pairs are also drawn from the part of the set the person's answers
 * point to, so the quiz narrows in. No image is shown twice. Selection is deterministic for a seed and a history, so the server can
 * replay it and the client can preload the next pair for either answer.
 *
 *   nextQuestion(images, history, seed)   the next pair with the model's guess, or null when done
 *   beliefFrom(images, history)           the belief after the answers so far
 *   applyAnswer(belief, left, right, choice)
 *   holdoutAccuracy(history)              { correct, total } over answered held-out pairs
 */
import { AXES, clamp, rng, zeroVector, type AxisKey, type AxisVector, type QuizImage } from "./axes";

export type Strategy = "contrast" | "isolate" | "explore" | "confirm" | "holdout";
export type Choice = "left" | "right" | "skip" | "neither";
export type Side = "left" | "right";

/** 14 comparisons: 10 teach the model, 4 are held out to measure it. */
export const QUIZ_PLAN: Strategy[] = [
  "contrast", "isolate", "isolate", "explore", "isolate", "holdout", "isolate",
  "explore", "holdout", "isolate", "confirm", "holdout", "explore", "holdout",
];
export const QUIZ_LENGTH = QUIZ_PLAN.length;
/** How sharply a preference turns into a choice. */
export const GAIN = 1.6;
/** "Neither" says a little about what both images share; it is worth this much of a pick. */
const NEITHER_WEIGHT = 0.35;

export interface Belief {
  mean: AxisVector;
  variance: AxisVector;
}

export interface Answered {
  left: string;
  right: string;
  strategy: Strategy;
  holdout: boolean;
  predicted: Side;
  /** Null while the question is still open. */
  choice: Choice | null;
}

export interface Question {
  index: number;
  left: string;
  right: string;
  strategy: Strategy;
  holdout: boolean;
  predicted: Side;
  /** 0 (a coin toss) to 1 (certain). */
  confidence: number;
}

export function priorBelief(): Belief {
  const variance = zeroVector();
  for (const a of AXES) variance[a] = 1;
  return { mean: zeroVector(), variance };
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export function diff(l: AxisVector, r: AxisVector): AxisVector {
  const d = zeroVector();
  for (const a of AXES) d[a] = l[a] - r[a];
  return d;
}

/** The chance the person picks the left image. */
export function pLeft(belief: Belief, left: AxisVector, right: AxisVector): number {
  let s = 0;
  for (const a of AXES) s += belief.mean[a] * (left[a] - right[a]);
  return sigmoid(GAIN * s);
}

export function predict(belief: Belief, left: AxisVector, right: AxisVector): { side: Side; confidence: number } {
  const p = pLeft(belief, left, right);
  return { side: p >= 0.5 ? "left" : "right", confidence: Math.abs(2 * p - 1) };
}

function observe(belief: Belief, d: AxisVector, target: number, weight = 1): Belief {
  let s = 0;
  for (const a of AXES) s += belief.mean[a] * d[a];
  const p = sigmoid(GAIN * s);
  const mean = { ...belief.mean };
  const variance = { ...belief.variance };
  for (const a of AXES) {
    const v = 1 / (1 / belief.variance[a] + weight * GAIN * GAIN * d[a] * d[a] * p * (1 - p));
    variance[a] = v;
    mean[a] = clamp(belief.mean[a] + weight * belief.variance[a] * GAIN * d[a] * (target - p), -3, 3);
  }
  return { mean, variance };
}

/** The belief after one answer. A skip teaches nothing; "neither" counts lightly against what the two share. */
export function applyAnswer(belief: Belief, left: AxisVector, right: AxisVector, choice: Choice): Belief {
  if (choice === "skip") return belief;
  if (choice === "neither") {
    // Treat the pair's midpoint as an image that lost to a neutral one.
    const mid = zeroVector();
    for (const a of AXES) mid[a] = (left[a] + right[a]) / 2;
    return observe(belief, mid, 0, NEITHER_WEIGHT);
  }
  return observe(belief, diff(left, right), choice === "left" ? 1 : 0);
}

export function beliefFrom(images: Map<string, QuizImage>, history: Answered[]): Belief {
  let b = priorBelief();
  for (const h of history) {
    if (h.holdout || !h.choice) continue;
    const l = images.get(h.left), r = images.get(h.right);
    if (!l || !r) continue;
    b = applyAnswer(b, l.axes, r.axes, h.choice);
  }
  return b;
}

/** The axis the model knows least about; ties go to the earlier axis. */
export function mostUncertainAxis(belief: Belief): AxisKey {
  let best: AxisKey = AXES[0];
  for (const a of AXES) if (belief.variance[a] > belief.variance[best] + 1e-9) best = a;
  return best;
}

function strongestAxis(belief: Belief): AxisKey {
  let best: AxisKey = AXES[0];
  for (const a of AXES) if (Math.abs(belief.mean[a]) > Math.abs(belief.mean[best]) + 1e-9) best = a;
  return best;
}

/** How much the person is expected to like a pair as a whole: -1 to 1. Zero before any answer. */
function affinity(belief: Belief, l: AxisVector, r: AxisVector): number {
  let s = 0;
  for (const a of AXES) s += belief.mean[a] * (l[a] + r[a]) / 2;
  return Math.tanh(s);
}
/** How much a pair's liking counts when choosing it: later pairs are drawn from the region the person prefers. */
const AFFINITY = 0.45;

/** How good a pair is for a strategy; higher is better. */
export function scorePair(strategy: Strategy, belief: Belief, l: QuizImage, r: QuizImage): number {
  const d = diff(l.axes, r.axes);
  const sameDomain = l.domain === r.domain ? 0.25 : 0;
  if (strategy === "isolate") {
    const a = mostUncertainAxis(belief);
    let others = 0;
    for (const b of AXES) if (b !== a) others += Math.abs(d[b]);
    // The uncertain axis differs, the rest is matched, and both images sit where the person's
    // taste already points, so the question refines it instead of re-asking what is settled.
    return Math.abs(d[a]) - 0.45 * others + sameDomain + AFFINITY * affinity(belief, l.axes, r.axes);
  }
  if (strategy === "explore") {
    const p = pLeft(belief, l.axes, r.axes);
    let info = 0;
    for (const a of AXES) info += belief.variance[a] * d[a] * d[a];
    // Most information where the model cannot call it.
    return info * (4 * p * (1 - p)) ** 2 + sameDomain * 0.5 + AFFINITY * affinity(belief, l.axes, r.axes);
  }
  if (strategy === "confirm") {
    const a = strongestAxis(belief);
    const c = Math.abs(2 * pLeft(belief, l.axes, r.axes) - 1);
    // Fairly sure but not a foregone conclusion, and clearly about the strongest axis.
    return Math.abs(d[a]) - Math.abs(c - 0.6) + sameDomain;
  }
  // contrast
  let dist = 0;
  for (const a of AXES) dist += d[a] * d[a];
  return Math.sqrt(dist) + sameDomain;
}

/** Pairs scoring within this of the best are all good enough: one is drawn by the seed, so people see different pairs. */
const NEAR_BEST = 0.18;
const NEAR_BEST_MAX = 10;

/**
 * The next question for a history (answered questions in order), or null when the quiz is over.
 * `images` is the whole quiz set in manifest order.
 */
export function nextQuestion(images: QuizImage[], history: Answered[], seed: number, plan: Strategy[] = QUIZ_PLAN): Question | null {
  const index = history.length;
  if (index >= plan.length) return null;
  const used = new Set<string>();
  for (const h of history) { used.add(h.left); used.add(h.right); }
  const pool = images.filter((i) => !used.has(i.id));
  if (pool.length < 2) return null;
  const byId = new Map(images.map((i) => [i.id, i]));
  const belief = beliefFrom(byId, history);
  const strategy = plan[index]!;
  const random = rng(seed * 7919 + index * 104729 + 17);

  let left: QuizImage, right: QuizImage;
  if (strategy === "holdout") {
    // A random unseen pair that differs enough to be a real choice. Chosen without looking at
    // what would flatter the model.
    const candidates: [QuizImage, QuizImage][] = [];
    for (let t = 0; t < 60; t++) {
      const a = pool[Math.floor(random() * pool.length)]!;
      const b = pool[Math.floor(random() * pool.length)]!;
      if (a.id === b.id) continue;
      let dist = 0;
      for (const k of AXES) dist += (a.axes[k] - b.axes[k]) ** 2;
      if (Math.sqrt(dist) >= 0.9) candidates.push([a, b]);
      if (candidates.length >= 1) break;
    }
    [left, right] = candidates[0] ?? [pool[0]!, pool[1]!];
  } else {
    const scored: { s: number; pair: [QuizImage, QuizImage] }[] = [];
    for (let i = 0; i < pool.length; i++) {
      for (let j = i + 1; j < pool.length; j++) scored.push({ s: scorePair(strategy, belief, pool[i]!, pool[j]!), pair: [pool[i]!, pool[j]!] });
    }
    scored.sort((x, y) => y.s - x.s);
    const near = scored.filter((x) => x.s >= scored[0]!.s - Math.max(NEAR_BEST, Math.abs(scored[0]!.s) * 0.1)).slice(0, NEAR_BEST_MAX);
    const pick = near[Math.floor(random() * near.length)]!.pair;
    // Which image goes on the left is random, so "left" carries no meaning.
    [left, right] = random() < 0.5 ? pick : [pick[1], pick[0]];
  }
  const p = predict(belief, left.axes, right.axes);
  // With no evidence the guess is a coin toss: make it a fair one.
  const side: Side = p.confidence < 1e-6 ? (random() < 0.5 ? "left" : "right") : p.side;
  return { index, left: left.id, right: right.id, strategy, holdout: strategy === "holdout", predicted: side, confidence: p.confidence };
}

/** How often the model guessed held-out pairs. Skips and "neither" are not counted. */
export function holdoutAccuracy(history: Answered[]): { correct: number; total: number } {
  let correct = 0, total = 0;
  for (const h of history) {
    if (!h.holdout || (h.choice !== "left" && h.choice !== "right")) continue;
    total++;
    if (h.choice === h.predicted) correct++;
  }
  return { correct, total };
}
