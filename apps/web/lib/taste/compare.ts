/**
 * Comparing and blending taste profiles. Pure, safe on the client. Unit tested in
 * tests/unit/taste-advanced.test.ts.
 *
 *   compareTastes(a, b)    STABLE, imported by the creative director task. A percentage, and per
 *                          dimension what the two profiles agree on, where they pull apart and
 *                          what only one of them has a view on. Deterministic; no Claude, no I/O.
 *   blendTastes(sources)   one profile from 2 to 3 with weights: rules merged with their source,
 *                          conflicts resolved by weight and listed
 *
 * Both work on derived text and numbers only (rules, colours, mood words, the centroid). Images
 * are never copied or compared here.
 */
import { hexDeltaE, paletteSimilarity, type TastePaletteEntry } from "@atelier/shared";
import { cosineSim, normalizeVec } from "./aggregate";
import { DIMENSIONS, DIMENSION_LABEL, MAX_RULES, type DimensionKey, type TasteDimensions } from "./model";
import { ruleConflict, sentenceList, textSimilarity } from "./text";

/** What compareTastes and blendTastes need from a profile version. A `TasteProfile` (lib/taste/repo.ts) fits once `dimensions` is filled with `dimensionsOf(profile)`. */
export interface ComparableTaste {
  name: string;
  palette: TastePaletteEntry[];
  dimensions: TasteDimensions | null;
  mood?: { term: string }[];
  subjects?: { term: string }[];
  centroid?: number[] | null;
}

export interface DimensionComparison {
  /** 0 to 1; null when either profile has nothing in this dimension. */
  score: number | null;
  agreements: { a: string; b: string }[];
  disagreements: { a: string; b: string; why: string }[];
  onlyA: string[];
  onlyB: string[];
}

export interface TasteComparison {
  /** 0 to 100; null when there is not enough in the two profiles to compare. */
  percent: number | null;
  enough: boolean;
  /** How much the figure rests on. */
  basis: { rulesA: number; rulesB: number; coloursA: number; coloursB: number; dimensionsCompared: number };
  dimensions: Record<DimensionKey, DimensionComparison>;
  sharedColours: { a: string; b: string; deltaE: number }[];
  /** One plain sentence. */
  summary: string;
  source: "local";
}

/** Two rules are "the same view" from this similarity up. */
export const AGREE_SIMILARITY = 0.6;
/** Two colours are "the same colour" below this ΔE. */
export const SAME_COLOUR_DELTA_E = 14;
const DIMENSION_WEIGHT: Record<DimensionKey, number> = { color: 1.5, lighting: 1, composition: 1, typography: 0.6, texture: 0.8, emotion: 1 };

function compareRules(ra: string[], rb: string[]): DimensionComparison {
  const agreements: DimensionComparison["agreements"] = [];
  const disagreements: DimensionComparison["disagreements"] = [];
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  ra.forEach((a, i) => {
    rb.forEach((b, j) => {
      const c = ruleConflict(a, b);
      if (c) {
        disagreements.push({ a, b, why: c.why });
        usedA.add(i);
        usedB.add(j);
      } else if (!usedA.has(i) && !usedB.has(j) && textSimilarity(a, b) >= AGREE_SIMILARITY) {
        agreements.push({ a, b });
        usedA.add(i);
        usedB.add(j);
      }
    });
  });
  const onlyA = ra.filter((_, i) => !usedA.has(i));
  const onlyB = rb.filter((_, j) => !usedB.has(j));
  const n = Math.min(ra.length, rb.length);
  // No overlap and no conflict is "different, not opposed": the middle of the scale.
  const score = n === 0 ? null : Math.max(0, Math.min(1, 0.5 + (0.5 * (agreements.length - disagreements.length)) / n));
  return { score, agreements, disagreements, onlyA, onlyB };
}

const asSwatches = (p: TastePaletteEntry[]) => p.map((x) => ({ hex: x.hex, proportion: Math.max(0.01, x.weight) }));

/**
 * Compare two taste profiles.
 *
 * @example
 *   const c = compareTastes(designerTaste, clientTaste);
 *   c.percent                          // 64, or null when c.enough is false
 *   c.dimensions.lighting.disagreements // [{ a: "Soft window light", b: "Hard direct flash", why: "…" }]
 */
export function compareTastes(a: ComparableTaste, b: ComparableTaste): TasteComparison {
  const dimensions = {} as Record<DimensionKey, DimensionComparison>;
  let total = 0;
  let weight = 0;
  let compared = 0;
  const sharedColours: TasteComparison["sharedColours"] = [];
  for (const pa of a.palette) {
    const best = b.palette.map((pb) => ({ pb, d: hexDeltaE(pa.hex, pb.hex) })).sort((x, y) => x.d - y.d)[0];
    if (best && best.d < SAME_COLOUR_DELTA_E && !sharedColours.some((s) => s.b === best.pb.hex)) sharedColours.push({ a: pa.hex, b: best.pb.hex, deltaE: Math.round(best.d * 10) / 10 });
  }
  for (const d of DIMENSIONS) {
    const cmp = compareRules(a.dimensions?.[d].rules ?? [], b.dimensions?.[d].rules ?? []);
    if (d === "color" && a.palette.length && b.palette.length) {
      const pal = (paletteSimilarity(asSwatches(a.palette), b.palette) + paletteSimilarity(asSwatches(b.palette), a.palette)) / 2;
      cmp.score = cmp.score === null ? pal : 0.7 * pal + 0.3 * cmp.score;
    }
    if (d === "emotion" && a.mood?.length && b.mood?.length) {
      const ma = new Set(a.mood.map((m) => m.term.toLowerCase()));
      const shared = b.mood.filter((m) => ma.has(m.term.toLowerCase())).length;
      const mood = shared / Math.min(ma.size, b.mood.length);
      cmp.score = cmp.score === null ? 0.3 + 0.7 * mood : 0.6 * cmp.score + 0.4 * (0.3 + 0.7 * mood);
    }
    if (cmp.score !== null) {
      cmp.score = Math.round(cmp.score * 100) / 100;
      total += cmp.score * DIMENSION_WEIGHT[d];
      weight += DIMENSION_WEIGHT[d];
      compared++;
    }
    dimensions[d] = cmp;
  }
  if (a.centroid && b.centroid && a.centroid.length === b.centroid.length) {
    const look = Math.max(0, Math.min(1, (cosineSim(a.centroid, b.centroid) - 0.5) / 0.5));
    total += look * 1.5;
    weight += 1.5;
  }
  const count = (t: ComparableTaste) => (t.dimensions ? DIMENSIONS.reduce((n, d) => n + t.dimensions![d].rules.length, 0) : 0);
  const basis = { rulesA: count(a), rulesB: count(b), coloursA: a.palette.length, coloursB: b.palette.length, dimensionsCompared: compared };
  const enough = compared >= 2;
  const percent = enough && weight > 0 ? Math.round((total / weight) * 100) : null;
  const apart = DIMENSIONS.filter((d) => dimensions[d].disagreements.length > 0).map((d) => DIMENSION_LABEL[d].toLowerCase());
  const together = DIMENSIONS.filter((d) => (dimensions[d].score ?? 0) >= 0.7).map((d) => DIMENSION_LABEL[d].toLowerCase());
  const summary = !enough
    ? `Not enough to compare yet: ${a.name} and ${b.name} need rules or colours in at least two of the same dimensions.`
    : [
        `${a.name} and ${b.name} overlap by about ${percent}%.`,
        together.length ? `Closest on ${sentenceList(together)}.` : "",
        apart.length ? `They pull apart on ${sentenceList(apart)}.` : "No direct contradictions were found.",
      ].filter(Boolean).join(" ");
  return { percent, enough, basis, dimensions, sharedColours, summary, source: "local" };
}

// ---------------------------------------------------------------------------
// Blending
// ---------------------------------------------------------------------------

export interface BlendSource {
  id: string;
  /** Any positive number; weights are normalised. */
  weight: number;
  taste: ComparableTaste & { style_brief: string; negative_brief: string };
}
export interface BlendedRule {
  dimension: DimensionKey;
  text: string;
  /** Names of the profiles this rule came from. */
  from: string[];
}
export interface BlendConflict {
  dimension: DimensionKey;
  kept: { text: string; from: string };
  dropped: { text: string; from: string };
  why: string;
}
export interface BlendResult {
  palette: TastePaletteEntry[];
  dimensions: TasteDimensions;
  rules: BlendedRule[];
  conflicts: BlendConflict[];
  style_brief: string;
  negative_brief: string;
  mood: { term: string; weight: number }[];
  subjects: { term: string; weight: number }[];
  centroid: number[] | null;
  sources: { id: string; name: string; weight: number }[];
}

export const MIN_BLEND_SOURCES = 2;
export const MAX_BLEND_SOURCES = 3;

/** Blend 2 to 3 profiles. The heavier profile wins a conflict; equal weights favour the one listed first. */
export function blendTastes(input: BlendSource[]): BlendResult {
  if (input.length < MIN_BLEND_SOURCES || input.length > MAX_BLEND_SOURCES) throw new Error(`Blend ${MIN_BLEND_SOURCES} to ${MAX_BLEND_SOURCES} profiles`);
  const sum = input.reduce((n, s) => n + Math.max(0, s.weight), 0) || 1;
  const sources = input.map((s, order) => ({ ...s, w: Math.max(0, s.weight) / sum, order })).sort((x, y) => y.w - x.w || x.order - y.order);
  const rules: BlendedRule[] = [];
  const conflicts: BlendConflict[] = [];
  const dimensions = {} as TasteDimensions;
  for (const d of DIMENSIONS) {
    const kept: (BlendedRule & { rank: number })[] = [];
    for (const s of sources) {
      (s.taste.dimensions?.[d].rules ?? []).forEach((text, i) => {
        const same = kept.find((k) => textSimilarity(k.text, text) >= AGREE_SIMILARITY && !ruleConflict(k.text, text));
        if (same) {
          if (!same.from.includes(s.taste.name)) same.from.push(s.taste.name);
          same.rank += s.w;
          return;
        }
        const clash = kept.map((k) => ({ k, c: ruleConflict(k.text, text) })).find((x) => x.c);
        if (clash) {
          conflicts.push({ dimension: d, kept: { text: clash.k.text, from: clash.k.from[0]! }, dropped: { text, from: s.taste.name }, why: clash.c!.why });
          return;
        }
        kept.push({ dimension: d, text, from: [s.taste.name], rank: s.w * (1 - i / (2 * MAX_RULES)) });
      });
    }
    kept.sort((x, y) => y.rank - x.rank);
    const top = kept.slice(0, MAX_RULES);
    rules.push(...top.map(({ dimension, text, from }) => ({ dimension, text, from })));
    const names = [...new Set(top.flatMap((k) => k.from))];
    const summary = top.length ? `Blended from ${sentenceList(names)}.` : "";
    dimensions[d] = d === "typography" ? { summary, rules: top.map((k) => k.text), detail: sources.find((s) => s.taste.dimensions?.typography.detail)?.taste.dimensions?.typography.detail } : { summary, rules: top.map((k) => k.text) };
  }
  dimensions.source = "local";
  dimensions.built_at = new Date().toISOString();

  // Palette: every colour at its profile's share; near-identical colours merge into the heavier one.
  const merged: TastePaletteEntry[] = [];
  for (const s of sources) {
    const total = s.taste.palette.reduce((n, p) => n + Math.max(0.01, p.weight), 0) || 1;
    for (const p of s.taste.palette) {
      const w = (Math.max(0.01, p.weight) / total) * s.w;
      const near = merged.find((m) => hexDeltaE(m.hex, p.hex) < SAME_COLOUR_DELTA_E);
      if (near) near.weight += w;
      else merged.push({ ...p, hex: p.hex.toLowerCase(), weight: w });
    }
  }
  merged.sort((x, y) => y.weight - x.weight);
  const palette = merged.slice(0, 8);
  const ptotal = palette.reduce((n, p) => n + p.weight, 0) || 1;
  for (const p of palette) p.weight = Math.round((p.weight / ptotal) * 1000) / 1000;

  const terms = (pick: (t: BlendSource["taste"]) => { term: string }[] | undefined) => {
    const m = new Map<string, number>();
    for (const s of sources) (pick(s.taste) ?? []).forEach((x, i, all) => m.set(x.term.toLowerCase(), (m.get(x.term.toLowerCase()) ?? 0) + s.w * (1 - i / (all.length + 1))));
    return [...m.entries()].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([term, weight]) => ({ term, weight: Math.round(weight * 1000) / 1000 }));
  };
  let centroid: number[] | null = null;
  for (const s of sources) {
    const c = s.taste.centroid;
    if (!c) continue;
    const n = normalizeVec(c);
    if (centroid && centroid.length !== n.length) continue;
    centroid ??= new Array<number>(n.length).fill(0);
    for (let i = 0; i < n.length; i++) centroid[i]! += n[i]! * s.w;
  }
  const share = sources.map((s) => `${s.taste.name} (${Math.round(s.w * 100)}%)`);
  const style_brief = [
    `A blend of ${sentenceList(share)}.`,
    ...sources.filter((s) => s.taste.style_brief.trim()).map((s) => `From ${s.taste.name}: ${s.taste.style_brief.trim()}`),
  ].join("\n\n").slice(0, 2900);
  const negative_brief = [...new Set(sources.flatMap((s) => s.taste.negative_brief.split(/,\s*/).map((x) => x.trim().toLowerCase()).filter(Boolean)))].join(", ").slice(0, 1900);
  return {
    palette, dimensions, rules, conflicts, style_brief, negative_brief,
    mood: terms((t) => t.mood), subjects: terms((t) => t.subjects),
    centroid: centroid ? normalizeVec(centroid) : null,
    sources: sources.map((s) => ({ id: s.id, name: s.taste.name, weight: Math.round(s.w * 100) / 100 })),
  };
}
