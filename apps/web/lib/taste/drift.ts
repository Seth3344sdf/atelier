/**
 * Noticing that taste is moving. Pure, safe on the client. Unit tested in tests/unit/taste-advanced.test.ts.
 *
 *   detectDrift({ recent, profile })   compares what was liked and rejected recently (the caller
 *        passes the last 30 days, capped at the latest 40 signals and at the newer half of the
 *        profile's history; the latest signals whatever their age when the month is quiet) with
 *        the active profile version:
 *          - palette shift: the recent likes' colours against the profile's palette
 *          - new recurring subjects: subjects that keep appearing in recent likes and are nowhere in the profile
 *          - rejected rules: rules whose own words describe images that were recently rejected
 *
 * Thresholds (documented for the UI): at least DRIFT_MIN_LIKES recent liked images, and a combined
 * score of DRIFT_THRESHOLD or more. Below either, `moving` is false and nothing is shown.
 */
import { hexDeltaE, paletteSimilarity, type TastePaletteEntry } from "@atelier/shared";
import { imageTerms, paletteStats, type TasteImage } from "./features";
import { DIMENSIONS, DIMENSION_LABEL, type DimensionKey, type TasteDimensions } from "./model";
import { isNegativeRule, sentenceList, sharedTokens, shortHash, tokenSet, tokens } from "./text";

export const DRIFT_MIN_LIKES = 8;
export const DRIFT_THRESHOLD = 0.3;
export const DRIFT_WINDOW_DAYS = 30;
export const DRIFT_WINDOW_SIGNALS = 40;

export interface DriftEvidence {
  image: TasteImage;
  /** Net signal score in points: positive liked, negative rejected. */
  score: number;
}
export interface DriftProfile {
  palette: TastePaletteEntry[];
  dimensions: TasteDimensions | null;
  subjects: { term: string }[];
  mood: { term: string }[];
  style_brief?: string;
}
export interface DriftReport {
  enough: boolean;
  likes: number;
  rejections: number;
  /** 0 to 1. */
  score: number;
  moving: boolean;
  palette: { shift: number; toward: { hex: string; share: number }[]; direction: string[] } | null;
  newSubjects: { term: string; count: number }[];
  rejectedRules: { dimension: DimensionKey; rule: string; count: number }[];
  /** "Your taste seems to be moving toward …"; null when not moving. */
  headline: string | null;
  /** Changes when what the notice says changes, so "Keep" silences this drift and not the next one. */
  signature: string;
}

function recentPalette(likes: DriftEvidence[]): { hex: string; share: number }[] {
  const merged: { hex: string; w: number }[] = [];
  for (const l of likes) {
    for (const s of l.image.palette ?? []) {
      if (!/^#[0-9a-fA-F]{6}$/.test(s.hex)) continue;
      const near = merged.find((m) => hexDeltaE(m.hex, s.hex) < 14);
      if (near) near.w += s.proportion;
      else merged.push({ hex: s.hex.toLowerCase(), w: s.proportion });
    }
  }
  const total = merged.reduce((n, m) => n + m.w, 0) || 1;
  return merged.sort((a, b) => b.w - a.w).slice(0, 5).map((m) => ({ hex: m.hex, share: Math.round((m.w / total) * 100) / 100 }));
}

export function detectDrift(input: { recent: DriftEvidence[]; profile: DriftProfile }): DriftReport {
  const likes = input.recent.filter((r) => r.score > 0);
  const rejects = input.recent.filter((r) => r.score < 0);
  const p = input.profile;
  const empty: DriftReport = { enough: false, likes: likes.length, rejections: rejects.length, score: 0, moving: false, palette: null, newSubjects: [], rejectedRules: [], headline: null, signature: "none" };
  if (likes.length < DRIFT_MIN_LIKES) return empty;

  // Palette shift.
  let palette: DriftReport["palette"] = null;
  const toward = recentPalette(likes);
  if (toward.length && p.palette.length) {
    const shift = Math.round((1 - paletteSimilarity(toward.map((t) => ({ hex: t.hex, proportion: t.share })), p.palette)) * 100) / 100;
    const now = paletteStats(toward.map((t) => ({ hex: t.hex, proportion: t.share })));
    const was = paletteStats(p.palette.map((x) => ({ hex: x.hex, proportion: Math.max(0.01, x.weight) })));
    const direction: string[] = [];
    if (now && was) {
      if (Math.abs(now.warmth - was.warmth) >= 0.15) direction.push(now.warmth > was.warmth ? "warmer colours" : "cooler colours");
      if (Math.abs(now.brightness - was.brightness) >= 0.12) direction.push(now.brightness > was.brightness ? "lighter tones" : "darker tones");
      if (Math.abs(now.saturation - was.saturation) >= 0.12) direction.push(now.saturation > was.saturation ? "stronger colour" : "quieter colour");
    }
    palette = { shift, toward: toward.filter((t) => Math.min(...p.palette.map((x) => hexDeltaE(x.hex, t.hex))) >= 20).slice(0, 3), direction };
  }

  // New recurring subjects.
  const known = new Set<string>([
    ...p.subjects.flatMap((s) => [s.term.toLowerCase(), ...tokens(s.term)]),
    ...p.mood.flatMap((s) => [s.term.toLowerCase(), ...tokens(s.term)]),
    ...tokens(p.style_brief),
    ...(p.dimensions ? DIMENSIONS.flatMap((d) => p.dimensions![d].rules.flatMap((r) => tokens(r))) : []),
  ]);
  const counts = new Map<string, number>();
  for (const l of likes) {
    const subjectTerms = new Set((l.image.analysis?.subjects ?? []).map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 3));
    for (const t of subjectTerms) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const need = Math.max(3, Math.ceil(likes.length * 0.3));
  const newSubjects = [...counts.entries()]
    .filter(([term, n]) => n >= need && !known.has(term) && !tokens(term).every((w) => known.has(w)))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([term, count]) => ({ term, count }));

  // Rules that describe what keeps being rejected (and not what keeps being liked).
  const rejectedRules: DriftReport["rejectedRules"] = [];
  if (p.dimensions && rejects.length >= 2) {
    const rejectTerms = rejects.map((r) => new Set(imageTerms(r.image)));
    const likeTerms = likes.map((r) => new Set(imageTerms(r.image)));
    for (const d of DIMENSIONS) {
      for (const rule of p.dimensions[d].rules) {
        if (isNegativeRule(rule)) continue;
        const rt = tokenSet(rule);
        const hit = (sets: Set<string>[]) => sets.filter((s) => sharedTokens(rt, s).length >= 2).length;
        const r = hit(rejectTerms);
        if (r >= 2 && r / rejects.length > hit(likeTerms) / likes.length) rejectedRules.push({ dimension: d, rule, count: r });
      }
    }
    rejectedRules.sort((a, b) => b.count - a.count);
    rejectedRules.splice(3);
  }

  const paletteScore = palette ? Math.max(0, Math.min(1, (palette.shift - 0.2) / 0.4)) : 0;
  const score = Math.round(Math.min(1, 0.55 * paletteScore + 0.3 * Math.min(1, newSubjects.length / 2) + 0.25 * Math.min(1, rejectedRules.length / 2)) * 100) / 100;
  const moving = score >= DRIFT_THRESHOLD;
  const towardWords = [
    ...(paletteScore > 0 ? (palette!.direction.length ? palette!.direction : ["a different palette"]) : []),
    ...newSubjects.slice(0, 2).map((s) => s.term),
  ];
  const awayWords = rejectedRules.slice(0, 1).map((r) => `away from the ${DIMENSION_LABEL[r.dimension].toLowerCase()} rule “${r.rule.length > 60 ? `${r.rule.slice(0, 57)}…` : r.rule}”`);
  const headline = moving
    ? `Your taste seems to be moving ${towardWords.length ? `toward ${sentenceList(towardWords)}` : ""}${towardWords.length && awayWords.length ? ", and " : ""}${awayWords.join("")}.`.replace("moving ,", "moving").replace("moving .", "moving.")
    : null;
  const signature = shortHash([palette?.direction.join("|") ?? "", palette?.toward.map((t) => t.hex).join("|") ?? "", newSubjects.map((s) => s.term).join("|"), rejectedRules.map((r) => r.rule).join("|")].join("~"));
  return { enough: true, likes: likes.length, rejections: rejects.length, score, moving, palette, newSubjects, rejectedRules, headline, signature };
}
