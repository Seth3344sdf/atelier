/**
 * Ranking recommendations. Pure, safe on the client. Unit tested in tests/unit/taste-advanced.test.ts.
 *
 *   rankRecommendations(candidates, ctx)   scores each candidate on eight named components and
 *        picks a list greedily so the list stays varied:
 *
 *        taste        closeness to the profile (embedding to its centre, palette to its palette)
 *        attributes   what the preference model learned from past picks (0.5 when there is no model)
 *        negative     penalty: matches a "never", resembles what was passed over, or carries a negative signal
 *        board        closeness to the board being worked on (when one is given)
 *        novelty      has not been acted on or shown much
 *        diversity    penalty at selection time: too close to something already in the list
 *        exposure     penalty: shown in the last EXPOSURE_DAYS days
 *        experimentation   the profile's setting, 0 (only the proven) to 1 (mostly the unfamiliar)
 *
 *   Every item carries its component values and a `why` line written from the components that
 *   actually moved it. Images someone rejected or disliked are never recommended.
 */
import { paletteSimilarity } from "@atelier/shared";
import { cosineSim } from "./aggregate";
import type { FitTaste } from "./explain";
import { imageTerms, type TasteImage } from "./features";
import { scoreImage, type PreferenceModel } from "./preference-model";
import { sharedTokens, tokens } from "./text";

export const EXPOSURE_DAYS = 7;

export interface RankCandidate extends TasteImage {
  /** Net signal score in points; negative means rejected. */
  signalScore: number;
  /** Explicit positive signals already given (approve, favourite, like): nothing new to discover. */
  acted: boolean;
  shownCount: number;
  lastShownAt: string | Date | null;
}
export interface RankContext {
  taste: FitTaste;
  model: PreferenceModel | null;
  board?: { centroid: number[] | null; name: string } | null;
  /** 0 to 1. */
  experimentation: number;
  limit: number;
  now?: number;
}
export interface RankComponents {
  taste: number;
  attributes: number;
  negative: number;
  board: number | null;
  novelty: number;
  diversity: number;
  exposure: number;
}
export interface RankedItem {
  id: string;
  score: number;
  components: RankComponents;
  why: string;
}

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const r2 = (n: number) => Math.round(n * 100) / 100;
const rescale = (cos: number) => clamp01((cos - 0.5) / 0.4);

export function rankRecommendations(candidates: RankCandidate[], ctx: RankContext): RankedItem[] {
  const now = ctx.now ?? Date.now();
  const e = clamp01(ctx.experimentation);
  const never = ctx.taste.never.map((n) => tokens(n));
  const scored = candidates
    .filter((c) => c.signalScore >= 0)
    .map((c) => {
      const emb = c.embedding && ctx.taste.centroid ? rescale(cosineSim(c.embedding, ctx.taste.centroid)) : null;
      const pal = c.palette?.length && ctx.taste.palette.length ? paletteSimilarity(c.palette, ctx.taste.palette) : null;
      const parts = [emb, pal].filter((x): x is number => x !== null);
      const taste = parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0.5;
      const m = ctx.model ? scoreImage(ctx.model, c, { palette: ctx.taste.palette }) : null;
      const attributes = m ? 1 / (1 + Math.exp(-m.score)) : 0.5;
      const terms = new Set(imageTerms(c));
      const breaksNever = never.some((n) => sharedTokens(n, terms).length >= 2);
      const likePassed = c.embedding && ctx.model?.disliked ? rescale(cosineSim(c.embedding, ctx.model.disliked)) : 0;
      const likeChosen = c.embedding && ctx.model?.liked ? rescale(cosineSim(c.embedding, ctx.model.liked)) : 0;
      const negative = clamp01((breaksNever ? 0.6 : 0) + Math.max(0, likePassed - likeChosen) * 0.6);
      const board = ctx.board?.centroid && c.embedding ? rescale(cosineSim(c.embedding, ctx.board.centroid)) : null;
      const novelty = clamp01((c.acted ? 0.2 : 1) - 0.15 * Math.min(4, c.shownCount));
      const days = c.lastShownAt ? (now - new Date(c.lastShownAt).getTime()) / 86_400_000 : Infinity;
      const exposure = days < EXPOSURE_DAYS ? clamp01(1 - days / EXPOSURE_DAYS) : 0;
      const exploit = 0.5 * taste + 0.3 * attributes + (board === null ? 0.1 * taste : 0.2 * board);
      const explore = 0.6 * novelty + 0.4 * (1 - taste);
      const base = (1 - e) * exploit + e * explore - 0.5 * negative - 0.25 * exposure;
      return { c, base, components: { taste: r2(taste), attributes: r2(attributes), negative: r2(negative), board: board === null ? null : r2(board), novelty: r2(novelty), diversity: 0, exposure: r2(exposure) }, top: m?.contributions[0] ?? null, breaksNever };
    });

  // Greedy selection with a diversity penalty (maximal marginal relevance).
  const picked: RankedItem[] = [];
  const chosen: typeof scored = [];
  const pool = [...scored];
  while (picked.length < ctx.limit && pool.length) {
    let best = -Infinity;
    let at = 0;
    let bestDiv = 0;
    pool.forEach((s, i) => {
      const div = chosen.length && s.c.embedding
        ? Math.max(...chosen.map((x) => (x.c.embedding ? rescale(cosineSim(s.c.embedding!, x.c.embedding)) : 0)))
        : 0;
      const v = s.base - 0.3 * div;
      if (v > best || (v === best && s.c.id < pool[at]!.c.id)) {
        best = v;
        at = i;
        bestDiv = div;
      }
    });
    const s = pool.splice(at, 1)[0]!;
    chosen.push(s);
    const comp = { ...s.components, diversity: r2(bestDiv) };
    const why: string[] = [];
    if (comp.taste >= 0.6) why.push(`close to ${ctx.taste.name} (${Math.round(comp.taste * 100)}%)`);
    if (s.top && s.top.contribution > 0.08) why.push(`past picks lean toward ${s.top.label}`);
    if (comp.board !== null && comp.board >= 0.6 && ctx.board) why.push(`fits the board ${ctx.board.name}`);
    if (e >= 0.4 && comp.novelty >= 0.8 && comp.taste < 0.6) why.push("something different, because experimentation is turned up");
    else if (comp.novelty >= 0.8) why.push("not used yet");
    if (s.breaksNever) why.push("but it matches something the profile rules out");
    if (comp.exposure > 0) why.push("shown recently, so ranked lower");
    picked.push({ id: s.c.id, score: r2(best), components: comp, why: why.length ? why.join("; ") : "an even match on every measure" });
  }
  return picked;
}
