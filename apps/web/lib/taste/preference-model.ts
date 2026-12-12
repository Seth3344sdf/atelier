/**
 * The pairwise preference model: which of two images will this person (or this profile) choose?
 * Pure, deterministic, safe on the client. Unit tested in tests/unit/taste-advanced.test.ts.
 *
 * It is a regularised logistic (Bradley-Terry style) model over the DIFFERENCE between two
 * images' features, so every weight reads as "prefers more of this":
 *
 *   measured from the palette   warmth, brightness, saturation, contrast, closeness to the profile's palette
 *   from the embedding          similarity to what was chosen before, and to what was passed over
 *   from the image's attributes up to 16 recurring words (mood, subject, light, composition, finish)
 *
 *   buildComparisons(evidence)   turn the ledger into "A was preferred to B" pairs, recency-weighted;
 *                                one pair in five from real side-by-side choices is held out and
 *                                never used for fitting
 *   fitPreferenceModel(...)      fit on the training pairs, evaluate on the held-out pairs
 *   scoreImage / predictChoice   rank a set, with a confidence that shrinks when evidence is thin
 *   explainWeights(model)        the largest weights in words
 *
 * Below MIN_TRAIN_PAIRS the model is not fitted (returns null) and callers fall back to brand match.
 * Nothing here crosses workspaces: a model is fitted on one profile's own evidence.
 */
import { paletteSimilarity } from "@atelier/shared";
import { cosineSim, normalizeVec } from "./aggregate";
import { imageTerms, statsOf, type TasteImage } from "./features";
import { shortHash } from "./text";

export const MODEL_VERSION = "pairwise-logit-1";
export const BASELINE_VERSION = "brand-match-0";
/** Fewer training pairs than this and no model is fitted. */
export const MIN_TRAIN_PAIRS = 6;
/** A choice loses half its weight after this many days. */
export const RECENCY_HALF_LIFE_DAYS = 90;
const VOCABULARY_SIZE = 16;
const L2 = 0.3;

export interface ChoiceSet {
  id: string;
  /** Everything that was shown side by side. */
  shown: string[];
  picked: string[];
  rejected: string[];
  at: string | Date | number;
}
export interface PointEvidence {
  assetId: string;
  /** Net signal score in points (lib/taste/weights.ts). */
  score: number;
  at: string | Date | number;
}
export interface Comparison {
  winner: string;
  loser: string;
  weight: number;
  /** Held out for evaluation: never used to fit. */
  holdout: boolean;
  source: "set" | "ledger";
}

const ms = (t: string | Date | number) => (typeof t === "number" ? t : new Date(t).getTime());
function recency(at: string | Date | number, now: number): number {
  const days = Math.max(0, (now - ms(at)) / 86_400_000);
  return Math.pow(0.5, days / RECENCY_HALF_LIFE_DAYS);
}
/** Deterministic: the same pair is always held out, whoever fits and whenever. */
export function isHeldOut(setId: string, winner: string, loser: string): boolean {
  return parseInt(shortHash(`${setId}:${[winner, loser].sort().join(":")}`), 36) % 5 === 0;
}

/**
 * Pairs from the evidence.
 *  - A side-by-side choice (drafts of one generation, a duel): the picked image beats every other
 *    image shown; beating one that was explicitly rejected counts 1.5 times.
 *  - The ledger at large: an image with a positive score beats an image with a negative one, at
 *    half weight, each positive image against at most four negatives (nearest in time).
 * Only side-by-side pairs are held out, because only they are real comparisons.
 */
export function buildComparisons(evidence: { sets: ChoiceSet[]; points: PointEvidence[] }, now: number = Date.now()): Comparison[] {
  const out: Comparison[] = [];
  const inSets = new Set<string>();
  for (const s of evidence.sets) {
    const picked = new Set(s.picked);
    const rejected = new Set(s.rejected);
    for (const w of s.picked) {
      for (const l of s.shown) {
        if (l === w || picked.has(l)) continue;
        inSets.add(`${w}>${l}`);
        out.push({ winner: w, loser: l, weight: round((rejected.has(l) ? 1.5 : 1) * recency(s.at, now)), holdout: isHeldOut(s.id, w, l), source: "set" });
      }
    }
  }
  const pos = evidence.points.filter((p) => p.score > 0);
  const neg = evidence.points.filter((p) => p.score < 0);
  for (const p of pos) {
    const nearest = [...neg].sort((a, b) => Math.abs(ms(a.at) - ms(p.at)) - Math.abs(ms(b.at) - ms(p.at)) || a.assetId.localeCompare(b.assetId)).slice(0, 4);
    for (const n of nearest) {
      if (n.assetId === p.assetId || inSets.has(`${p.assetId}>${n.assetId}`)) continue;
      const strength = Math.min(1, (p.score - n.score) / 9);
      out.push({ winner: p.assetId, loser: n.assetId, weight: round(0.5 * strength * Math.min(recency(p.at, now), recency(n.at, now))), holdout: false, source: "ledger" });
    }
  }
  return out.filter((c) => c.weight > 0.001);
}

export interface PreferenceModel {
  version: typeof MODEL_VERSION;
  weights: Record<string, number>;
  vocabulary: string[];
  liked: number[] | null;
  disliked: number[] | null;
  trainPairs: number;
  holdoutPairs: number;
  holdoutCorrect: number;
  /** How many held-out pairs brand match alone would have got right, out of baselinePairs. */
  baselineCorrect: number;
  baselinePairs: number;
}

export interface ModelContext {
  /** The profile's palette, for the "closeness to your palette" feature. */
  palette?: { hex: string }[];
}

const BASE_FEATURES = ["warmth", "brightness", "saturation", "contrast", "palette_match", "like_chosen", "like_passed"] as const;

export const FEATURE_LABEL: Record<string, string> = {
  warmth: "warmer colours",
  brightness: "brighter images",
  saturation: "more saturated colour",
  contrast: "higher contrast",
  palette_match: "colours close to the profile's palette",
  like_chosen: "images that look like earlier picks",
  like_passed: "images that look like ones passed over",
};
export function featureLabel(name: string): string {
  return FEATURE_LABEL[name] ?? `“${name.replace(/^term:/, "")}”`;
}

function features(image: TasteImage, m: Pick<PreferenceModel, "vocabulary" | "liked" | "disliked">, ctx: ModelContext): Record<string, number> {
  const s = statsOf(image);
  const f: Record<string, number> = {
    warmth: s?.warmth ?? 0,
    brightness: s ? s.brightness - 0.5 : 0,
    saturation: s ? s.saturation - 0.3 : 0,
    contrast: s ? s.contrast - 0.3 : 0,
    palette_match: image.palette?.length && ctx.palette?.length ? paletteSimilarity(image.palette, ctx.palette) - 0.5 : 0,
    like_chosen: image.embedding && m.liked ? cosineSim(image.embedding, m.liked) : 0,
    like_passed: image.embedding && m.disliked ? cosineSim(image.embedding, m.disliked) : 0,
  };
  if (m.vocabulary.length) {
    const terms = new Set(imageTerms(image));
    for (const t of m.vocabulary) f[`term:${t}`] = terms.has(t) ? 1 : 0;
  }
  return f;
}

function centroid(images: Map<string, TasteImage>, weighted: Map<string, number>): number[] | null {
  let acc: number[] | null = null;
  for (const [id, w] of weighted) {
    const e = images.get(id)?.embedding;
    if (!e) continue;
    const n = normalizeVec(e);
    acc ??= new Array<number>(n.length).fill(0);
    for (let i = 0; i < n.length; i++) acc[i]! += n[i]! * w;
  }
  return acc ? normalizeVec(acc).map((x) => Math.round(x * 1e4) / 1e4) : null;
}

/** Fit on the training pairs and evaluate on the held-out ones. Null when there is too little to fit. */
export function fitPreferenceModel(images: Map<string, TasteImage>, comparisons: Comparison[], ctx: ModelContext = {}): PreferenceModel | null {
  const usable = comparisons.filter((c) => images.has(c.winner) && images.has(c.loser));
  const train = usable.filter((c) => !c.holdout);
  const held = usable.filter((c) => c.holdout);
  if (train.length < MIN_TRAIN_PAIRS) return null;

  // Vocabulary: words that separate winners from losers in training, most lopsided first.
  const tally = new Map<string, { win: number; lose: number }>();
  const wonW = new Map<string, number>();
  const lostW = new Map<string, number>();
  const seenTerms = new Map<string, Set<string>>();
  const termsOf = (id: string) => {
    let t = seenTerms.get(id);
    if (!t) seenTerms.set(id, (t = new Set(imageTerms(images.get(id)!))));
    return t;
  };
  for (const c of train) {
    wonW.set(c.winner, (wonW.get(c.winner) ?? 0) + c.weight);
    lostW.set(c.loser, (lostW.get(c.loser) ?? 0) + c.weight);
    const tw = termsOf(c.winner);
    const tl = termsOf(c.loser);
    for (const t of tw) if (!tl.has(t)) (tally.get(t) ?? tally.set(t, { win: 0, lose: 0 }).get(t)!).win += c.weight;
    for (const t of tl) if (!tw.has(t)) (tally.get(t) ?? tally.set(t, { win: 0, lose: 0 }).get(t)!).lose += c.weight;
  }
  const vocabulary = [...tally.entries()]
    .map(([term, v]) => ({ term, gap: Math.abs(v.win - v.lose), n: v.win + v.lose }))
    .filter((x) => x.n >= 1.5 && !x.term.includes(" "))
    .sort((a, b) => b.gap - a.gap || a.term.localeCompare(b.term))
    .slice(0, VOCABULARY_SIZE)
    .map((x) => x.term)
    .sort();

  const shell = { vocabulary, liked: centroid(images, wonW), disliked: centroid(images, lostW) };
  const names = [...BASE_FEATURES, ...vocabulary.map((t) => `term:${t}`)];
  const cache = new Map<string, number[]>();
  const vec = (id: string) => {
    let v = cache.get(id);
    if (!v) {
      const f = features(images.get(id)!, shell, ctx);
      cache.set(id, (v = names.map((n) => f[n] ?? 0)));
    }
    return v;
  };
  const diffs = train.map((c) => ({ d: vec(c.winner).map((x, i) => x - vec(c.loser)[i]!), w: c.weight }));
  const W = diffs.reduce((a, x) => a + x.w, 0) || 1;
  const theta = new Array<number>(names.length).fill(0);
  for (let iter = 0; iter < 400; iter++) {
    const grad = theta.map((t) => L2 * t * (1 / Math.max(1, train.length)));
    for (const { d, w } of diffs) {
      let z = 0;
      for (let i = 0; i < d.length; i++) z += theta[i]! * d[i]!;
      const g = -w / (1 + Math.exp(z)) / W;
      for (let i = 0; i < d.length; i++) grad[i]! += g * d[i]!;
    }
    for (let i = 0; i < theta.length; i++) theta[i]! -= 0.8 * grad[i]!;
  }
  const weights = Object.fromEntries(names.map((n, i) => [n, Math.round(theta[i]! * 1000) / 1000]));
  const model: PreferenceModel = { version: MODEL_VERSION, weights, ...shell, trainPairs: train.length, holdoutPairs: held.length, holdoutCorrect: 0, baselineCorrect: 0, baselinePairs: 0 };
  for (const c of held) {
    const w = images.get(c.winner)!;
    const l = images.get(c.loser)!;
    if (scoreImage(model, w, ctx).score > scoreImage(model, l, ctx).score) model.holdoutCorrect++;
    if (typeof w.brand_match === "number" && typeof l.brand_match === "number") {
      model.baselinePairs++;
      if (w.brand_match > l.brand_match) model.baselineCorrect++;
    }
  }
  return model;
}

export interface Contribution {
  feature: string;
  label: string;
  /** The image's value for the feature. */
  value: number;
  weight: number;
  contribution: number;
}

/** One image's utility under the model, with what moved it (largest first). */
export function scoreImage(model: PreferenceModel, image: TasteImage, ctx: ModelContext = {}): { score: number; contributions: Contribution[] } {
  const f = features(image, model, ctx);
  let score = 0;
  const contributions: Contribution[] = [];
  for (const [name, weight] of Object.entries(model.weights)) {
    const value = f[name] ?? 0;
    const c = weight * value;
    score += c;
    if (Math.abs(c) > 0.005) contributions.push({ feature: name, label: featureLabel(name), value: round(value), weight, contribution: round(c) });
  }
  contributions.sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
  return { score: round(score), contributions };
}

export interface ChoicePrediction {
  ranked: { id: string; score: number; probability: number }[];
  predictedId: string;
  /** The probability given to the top option, pulled toward chance when the model has seen little. */
  confidence: number;
  modelVersion: string;
}

/** Rank a set of options. Ties keep the order given. */
export function predictChoice(model: PreferenceModel, candidates: TasteImage[], ctx: ModelContext = {}): ChoicePrediction | null {
  if (candidates.length < 2) return null;
  const scored = candidates.map((c, i) => ({ id: c.id, score: scoreImage(model, c, ctx).score, i }));
  const max = Math.max(...scored.map((s) => s.score));
  const exp = scored.map((s) => Math.exp(s.score - max));
  const Z = exp.reduce((a, b) => a + b, 0);
  const chance = 1 / candidates.length;
  const trust = model.trainPairs / (model.trainPairs + 12);
  const ranked = scored
    .map((s, i) => ({ id: s.id, score: s.score, probability: round(chance + (exp[i]! / Z - chance) * trust), i: s.i }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ id, score, probability }) => ({ id, score, probability }));
  return { ranked, predictedId: ranked[0]!.id, confidence: ranked[0]!.probability, modelVersion: MODEL_VERSION };
}

/** The fallback when there is no model: the highest brand match, with no claim to confidence beyond chance. */
export function predictByBrandMatch(candidates: { id: string; brand_match?: number | null }[]): ChoicePrediction | null {
  if (candidates.length < 2) return null;
  const chance = round(1 / candidates.length);
  const ranked = candidates
    .map((c, i) => ({ id: c.id, score: c.brand_match ?? 0, probability: chance, i }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map(({ id, score, probability }) => ({ id, score, probability }));
  return { ranked, predictedId: ranked[0]!.id, confidence: chance, modelVersion: BASELINE_VERSION };
}

/** The strongest learned preferences in words, for the "what the model has learned" list. */
export function explainWeights(model: PreferenceModel, max = 6): { feature: string; label: string; weight: number; direction: "toward" | "away" }[] {
  return Object.entries(model.weights)
    .filter(([, w]) => Math.abs(w) >= 0.05)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, max)
    .map(([feature, weight]) => ({ feature, label: featureLabel(feature), weight, direction: weight > 0 ? ("toward" as const) : ("away" as const) }));
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
