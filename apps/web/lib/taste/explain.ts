/**
 * "Why Atelier thinks this fits": the local explanation. Pure, safe on the client.
 *
 *   explainFitLocal(image, taste, model?)   2 to 3 reasons tied to named rules and colours, and one
 *                                           reason it might not fit, from features that can be checked:
 *                                           palette distance (ΔE), the words in the image's analysis
 *                                           against the profile's rules, the embedding, and (when a
 *                                           preference model exists) what past picks say
 *
 * Every reason names the rule or the colour it rests on. When fewer than two true reasons exist the
 * list is shorter rather than padded: `thin` is set and the UI says so.
 * The server entry point with Claude is `explainFit` in lib/taste/advanced.ts.
 */
import { hexDeltaE, paletteSimilarity, type TastePaletteEntry } from "@atelier/shared";
import { cosineSim } from "./aggregate";
import { imageTerms, statsOf, type TasteImage } from "./features";
import { DIMENSIONS, DIMENSION_LABEL, type DimensionKey, type TasteDimensions } from "./model";
import { scoreImage, type PreferenceModel } from "./preference-model";
import { axisSides, isNegativeRule, sharedTokens, tokenSet, tokens } from "./text";

export interface FitTaste {
  name: string;
  palette: TastePaletteEntry[];
  dimensions: TasteDimensions | null;
  centroid: number[] | null;
  /** Things the profile rules out (the grammar's "never" list and the avoid list). */
  never: string[];
}

export interface FitReason {
  kind: "colour" | "rule" | "overall" | "history" | "never";
  text: string;
  dimension?: DimensionKey;
  /** The exact rule this reason rests on. */
  rule?: string;
  hex?: string;
  /** 0 to 1, for ordering only. */
  strength: number;
}

export interface FitExplanation {
  /** 0 to 1; null when there is nothing to measure against. */
  score: number | null;
  reasons: FitReason[];
  /** The one reason it might not fit. */
  caution: FitReason | null;
  /** Fewer than two real reasons were found. */
  thin: boolean;
  source: "claude" | "local";
  basis: { rules: number; colours: number; pairs: number };
}

const DIM_TEXT: Record<Exclude<DimensionKey, "color">, (i: TasteImage) => string> = {
  lighting: (i) => i.analysis?.lighting ?? "",
  composition: (i) => i.analysis?.composition ?? "",
  typography: (i) => i.analysis?.typography_observed ?? "",
  texture: (i) => `${(i.analysis?.style_keywords ?? []).join(" ")} ${i.analysis?.background ?? ""}`,
  emotion: (i) => (i.analysis?.mood ?? []).join(" "),
};

const quote = (s: string) => `“${s.length > 90 ? `${s.slice(0, 87)}…` : s}”`;

export function explainFitLocal(image: TasteImage, taste: FitTaste, model?: PreferenceModel | null): FitExplanation {
  const reasons: FitReason[] = [];
  const cautions: FitReason[] = [];
  const dims = taste.dimensions;
  const ruleCount = dims ? DIMENSIONS.reduce((n, d) => n + dims[d].rules.length, 0) : 0;
  const swatches = (image.palette ?? []).filter((s) => /^#[0-9a-fA-F]{6}$/.test(s.hex)).sort((a, b) => b.proportion - a.proportion);

  // Colours: each of the image's main colours against the nearest profile colour.
  let paletteScore: number | null = null;
  if (swatches.length && taste.palette.length) {
    paletteScore = paletteSimilarity(swatches, taste.palette);
    const near = swatches
      .map((s) => {
        const best = taste.palette.map((p) => ({ p, d: hexDeltaE(s.hex, p.hex) })).sort((a, b) => a.d - b.d)[0]!;
        return { s, ...best };
      });
    const close = near.filter((n) => n.d <= 18 && n.s.proportion >= 0.08).sort((a, b) => b.s.proportion - a.s.proportion)[0];
    if (close) {
      reasons.push({
        kind: "colour", hex: close.p.hex, strength: 0.6 + 0.4 * (1 - close.d / 18),
        text: `Its ${close.s.hex.toUpperCase()} (about ${Math.round(close.s.proportion * 100)}% of the image) sits close to your ${close.p.role} colour ${close.p.hex.toUpperCase()}.`,
      });
    }
    const far = near.filter((n) => n.d >= 38 && n.s.proportion >= 0.2).sort((a, b) => b.s.proportion - a.s.proportion)[0];
    if (far) {
      cautions.push({
        kind: "colour", hex: far.s.hex, strength: Math.min(1, far.s.proportion + far.d / 100),
        text: `${far.s.hex.toUpperCase()} covers about ${Math.round(far.s.proportion * 100)}% of it and is far from every colour in the palette (nearest: ${far.p.hex.toUpperCase()}).`,
      });
    }
  }

  // Rules: the words in what was read from the image against each rule of each dimension.
  const terms = new Set(imageTerms(image));
  if (dims) {
    for (const d of DIMENSIONS) {
      if (d === "color") continue;
      const said = DIM_TEXT[d](image);
      const saidTokens = tokenSet(said);
      const saidSides = axisSides(saidTokens.size ? saidTokens : terms);
      for (const rule of dims[d].rules) {
        const negative = isNegativeRule(rule);
        const shared = sharedTokens(tokens(rule), saidTokens.size ? saidTokens : terms);
        const sides = axisSides(rule);
        const opposed = sides.find((s) => saidSides.some((x) => x.axis.key === s.axis.key && x.side !== s.side));
        const sameSide = sides.find((s) => saidSides.some((x) => x.axis.key === s.axis.key && x.side === s.side));
        const seen = said.trim() ? quote(said.trim()) : null;
        if (!negative && (shared.length >= 2 || (shared.length >= 1 && sameSide))) {
          reasons.push({
            kind: "rule", dimension: d, rule, strength: Math.min(1, 0.45 + 0.15 * shared.length + (sameSide ? 0.15 : 0)),
            text: `Follows your ${DIMENSION_LABEL[d].toLowerCase()} rule ${quote(rule)}${seen ? `: the image reads as ${seen}` : ` (shared: ${shared.slice(0, 3).join(", ")})`}.`,
          });
        } else if (!negative && opposed) {
          const other = saidSides.find((x) => x.axis.key === opposed.axis.key)!;
          cautions.push({
            kind: "rule", dimension: d, rule, strength: 0.8,
            text: `Your ${DIMENSION_LABEL[d].toLowerCase()} rule ${quote(rule)} asks for ${opposed.term}; this image reads as ${other.term}.`,
          });
        } else if (negative && (shared.length >= 2 || (shared.length >= 1 && sameSide))) {
          cautions.push({
            kind: "never", dimension: d, rule, strength: 0.9,
            text: `It may break your ${DIMENSION_LABEL[d].toLowerCase()} rule ${quote(rule)} (the image: ${seen ?? shared.join(", ")}).`,
          });
        }
      }
    }
  }
  for (const never of taste.never) {
    const shared = sharedTokens(tokens(never), terms);
    if (shared.length >= 2) cautions.push({ kind: "never", rule: never, strength: 0.85, text: `The profile rules out ${quote(never)}, and this image is described with ${shared.slice(0, 3).join(", ")}.` });
  }

  // Overall look: the embedding against the profile's centre.
  let embeddingScore: number | null = null;
  if (image.embedding && taste.centroid) {
    const cos = cosineSim(image.embedding, taste.centroid);
    embeddingScore = Math.max(0, Math.min(1, (cos - 0.5) / 0.4));
    if (embeddingScore >= 0.6) reasons.push({ kind: "overall", strength: 0.3 + 0.4 * embeddingScore, text: `Its overall look is close to the images ${taste.name} was built from (similarity ${cos.toFixed(2)}).` });
    else if (embeddingScore <= 0.3) cautions.push({ kind: "overall", strength: 0.5, text: `Its overall look is some way from the images ${taste.name} was built from (similarity ${cos.toFixed(2)}).` });
  }

  // History: what past picks say, when there is a fitted model.
  if (model) {
    const { contributions } = scoreImage(model, image, { palette: taste.palette });
    const up = contributions.find((c) => c.contribution > 0.08);
    const down = contributions.find((c) => c.contribution < -0.08);
    if (up) reasons.push({ kind: "history", strength: Math.min(0.9, 0.4 + up.contribution), text: `Past picks lean toward ${up.label}, and this image has that (from ${model.trainPairs} comparisons).` });
    if (down) cautions.push({ kind: "history", strength: Math.min(0.7, 0.3 - down.contribution), text: `Past picks lean away from ${down.label} (from ${model.trainPairs} comparisons).` });
  }

  // Spread the reasons: at most one per dimension, strongest first, three at most.
  const picked: FitReason[] = [];
  const seenKeys = new Set<string>();
  for (const r of [...reasons].sort((a, b) => b.strength - a.strength)) {
    const key = r.kind === "rule" ? `rule:${r.dimension}` : r.kind;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    picked.push(r);
    if (picked.length === 3) break;
  }
  let caution = [...cautions].sort((a, b) => b.strength - a.strength)[0] ?? null;
  if (!caution) {
    // Nothing argues against it: say what could not be checked instead of inventing a doubt.
    const s = statsOf(image);
    const unchecked = dims ? DIMENSIONS.filter((d) => d !== "color" && dims[d].rules.length > 0 && !picked.some((r) => r.dimension === d)) : [];
    if (unchecked.length) {
      caution = { kind: "rule", dimension: unchecked[0], strength: 0.2, text: `Nothing read from the image speaks to your ${DIMENSION_LABEL[unchecked[0]!].toLowerCase()} rules, so that part is unchecked.` };
    } else if (!swatches.length || !s) {
      caution = { kind: "colour", strength: 0.2, text: "The image has no measured palette yet, so its colours are unchecked." };
    } else if (ruleCount === 0) {
      caution = { kind: "rule", strength: 0.2, text: "The profile has no rules yet, so only colour and overall look were compared." };
    }
  }
  const parts = [paletteScore, embeddingScore].filter((x): x is number => x !== null);
  const ruleLift = Math.min(0.15, 0.05 * picked.filter((r) => r.kind === "rule").length) - (caution && caution.strength >= 0.8 ? 0.15 : 0);
  const score = parts.length ? Math.max(0, Math.min(1, Math.round((parts.reduce((a, b) => a + b, 0) / parts.length + ruleLift) * 100) / 100)) : null;
  return {
    score, reasons: picked, caution, thin: picked.length < 2, source: "local",
    basis: { rules: ruleCount, colours: taste.palette.length, pairs: model?.trainPairs ?? 0 },
  };
}
