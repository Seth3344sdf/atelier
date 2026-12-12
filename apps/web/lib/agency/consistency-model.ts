/**
 * Brand consistency: the part that is plain arithmetic. Pure, so it is unit-tested and shared by
 * the Claude path and the basic (local) path.
 *
 * Both paths end the same way: colour rules are always measured from the image's own palette, and
 * the verdict comes from `verdictFor`, so a mandatory or prohibited colour rule binds whether or not
 * Claude wrote the explanation.
 *
 * Thresholds (documented in the UI): 70 and above passes, 45 to 69 needs a look, below 45 is off-brand.
 * Colour tolerance is a CIE76 ΔE distance; 14 is "clearly the same colour in a photograph".
 */
import { hexDeltaE, paletteSimilarity } from "@atelier/shared";

export const PASS_SCORE = 70;
export const REVIEW_SCORE = 45;
export const DEFAULT_TOLERANCE = 14;
/** A mandatory colour counts as present from this share of the image. */
export const PRESENT_SHARE = 0.03;
/** A prohibited colour counts as a violation from this share of the image. */
export const PROHIBITED_SHARE = 0.1;

export type RuleLevel = "mandatory" | "preferred" | "experimental" | "prohibited";
export type Verdict = "pass" | "review" | "off_brand";
export const VERDICT_LABEL: Record<Verdict, string> = { pass: "On brand", review: "Needs a look", off_brand: "Off brand" };

export interface ColorRule {
  hex: string;
  tolerance: number;
  level: RuleLevel;
  text: string;
}
export interface Swatch {
  hex: string;
  proportion: number;
}
export interface RuleViolation {
  rule: string;
  level: "mandatory" | "prohibited";
  detail: string;
}
export interface DimensionScore {
  /** 0 to 100, or null when this check could not measure it. */
  score: number | null;
  note: string;
}
export const CHECK_DIMENSIONS = ["palette", "light", "composition", "finish"] as const;
export type CheckDimension = (typeof CHECK_DIMENSIONS)[number];
export const CHECK_DIMENSION_LABEL: Record<CheckDimension, string> = { palette: "Palette", light: "Light", composition: "Composition", finish: "Finish" };

export interface ImageCheck {
  asset_id: string;
  verdict: Verdict;
  score: number;
  dimensions: Record<CheckDimension, DimensionScore>;
  defects: string[];
  reasons: string[];
  changes: string[];
  violations: RuleViolation[];
}

/** Share of the image (0 to 1) covered by swatches within the tolerance of a colour. */
export function shareNear(palette: Swatch[], hex: string, tolerance: number): number {
  return palette.reduce((sum, s) => (hexDeltaE(s.hex, hex) <= tolerance ? sum + s.proportion : sum), 0);
}

/** Mandatory colours that are missing and prohibited colours that are present. */
export function colorViolations(palette: Swatch[], rules: ColorRule[]): RuleViolation[] {
  const out: RuleViolation[] = [];
  for (const r of rules) {
    const share = shareNear(palette, r.hex, r.tolerance);
    if (r.level === "mandatory" && share < PRESENT_SHARE) {
      out.push({ rule: r.text, level: "mandatory", detail: `${r.hex} is required but covers ${pct(share)} of the image` });
    } else if (r.level === "prohibited" && share >= PROHIBITED_SHARE) {
      out.push({ rule: r.text, level: "prohibited", detail: `${r.hex} is not allowed but covers ${pct(share)} of the image` });
    }
  }
  return out;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/**
 * The colours an image is measured against: the allowed colour rules together with the fallback
 * palette (the taste profile's, else the brand kit's). Rules name the few brand colours; the learned
 * palette carries the neutrals real photographs are mostly made of, so both count as on-palette.
 */
export function allowedPalette(rules: ColorRule[], fallback: { hex: string }[]): { hex: string }[] {
  const seen = new Set<string>();
  const out: { hex: string }[] = [];
  for (const c of [...rules.filter((r) => r.level === "mandatory" || r.level === "preferred"), ...fallback]) {
    const hex = c.hex.toLowerCase();
    if (!seen.has(hex)) {
      seen.add(hex);
      out.push({ hex });
    }
  }
  return out;
}

/** 0 to 100: how close the image's palette sits to the allowed palette. Null with nothing to compare. */
export function paletteScore(palette: Swatch[] | null, allowed: { hex: string }[]): number | null {
  if (!palette?.length || !allowed.length) return null;
  return Math.round(paletteSimilarity(palette, allowed) * 100);
}

/** 0 to 100 from a cosine similarity to the brand's reference images: 0.5 maps to 0, 0.9 to 100. */
export function embeddingScore(cos: number | null): number | null {
  if (cos === null || Number.isNaN(cos)) return null;
  return Math.round(Math.max(0, Math.min(1, (cos - 0.5) / 0.4)) * 100);
}

export function cosine(a: number[] | null, b: number[] | null): number | null {
  if (!a || !b || a.length !== b.length || a.length === 0) return null;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : null;
}

export function verdictFor(score: number, violations: RuleViolation[]): Verdict {
  if (violations.some((v) => v.level === "prohibited") || score < REVIEW_SCORE) return "off_brand";
  if (violations.length > 0 || score < PASS_SCORE) return "review";
  return "pass";
}

export interface LocalInput {
  asset_id: string;
  palette: Swatch[] | null;
  embedding: number[] | null;
}
export interface LocalContext {
  colorRules: ColorRule[];
  /** The taste profile's palette, else the brand kit colours. */
  fallbackPalette: { hex: string }[];
  centroid: number[] | null;
}

/**
 * The basic check: palette distance and similarity to the brand's reference images. Light,
 * composition and finish are not measured here and say so.
 */
export function localCheck(image: LocalInput, ctx: LocalContext): ImageCheck {
  const allowed = allowedPalette(ctx.colorRules, ctx.fallbackPalette);
  const pal = paletteScore(image.palette, allowed);
  const cos = cosine(image.embedding, ctx.centroid);
  const emb = embeddingScore(cos);
  const violations = image.palette ? colorViolations(image.palette, ctx.colorRules) : [];
  const measured = [pal, emb].filter((v): v is number => v !== null);
  const score = pal !== null && emb !== null ? Math.round(0.6 * emb + 0.4 * pal) : measured[0] ?? 0;
  const reasons: string[] = [];
  const changes: string[] = [];
  if (measured.length === 0) {
    reasons.push("There is nothing to compare against yet: add brand colours or build the taste profile.");
  } else {
    if (pal !== null) reasons.push(pal >= PASS_SCORE ? `Colours sit close to the brand palette (${pal}/100).` : pal >= REVIEW_SCORE ? `Colours are partly on palette (${pal}/100).` : `Colours are far from the brand palette (${pal}/100).`);
    if (emb !== null) reasons.push(emb >= PASS_SCORE ? `Overall look is close to the brand's reference images (${emb}/100).` : emb >= REVIEW_SCORE ? `Overall look is somewhat like the brand's reference images (${emb}/100).` : `Overall look is unlike the brand's reference images (${emb}/100).`);
  }
  for (const v of violations) reasons.push(`${v.level === "mandatory" ? "Required colour missing" : "Prohibited colour present"}: ${v.detail}.`);
  if (pal !== null && pal < PASS_SCORE && allowed.length) changes.push(`Move the dominant colours toward ${allowed.slice(0, 3).map((c) => c.hex).join(", ")}.`);
  for (const v of violations) changes.push(v.level === "mandatory" ? `Bring in ${v.rule}.` : `Remove or reduce ${v.rule}.`);
  if (emb !== null && emb < REVIEW_SCORE) changes.push("Regenerate with the brand's reference images attached, or pick a closer option.");
  const notMeasured: DimensionScore = { score: null, note: "Not measured by the basic check" };
  return {
    asset_id: image.asset_id,
    verdict: measured.length === 0 ? "review" : verdictFor(score, violations),
    score,
    dimensions: {
      palette: { score: pal, note: pal === null ? "No brand palette to compare with" : `Distance from ${ctx.colorRules.some((r) => r.level === "mandatory" || r.level === "preferred") ? "the allowed colours and the brand palette" : "the brand palette"}` },
      light: notMeasured,
      composition: notMeasured,
      finish: notMeasured,
    },
    defects: [],
    reasons,
    changes,
    violations,
  };
}

export interface ClaudeImageReview {
  index: number;
  score: number;
  palette: number;
  light: number;
  composition: number;
  finish: number;
  defects: string[];
  reasons: string[];
  changes: string[];
}

/** Claude's review joined with the measured colour rules. `index` is 1-based, in the order the images were sent. */
export function mergeClaudeReview(image: LocalInput, review: ClaudeImageReview, ctx: LocalContext): ImageCheck {
  const violations = image.palette ? colorViolations(image.palette, ctx.colorRules) : [];
  const score = Math.round(review.score);
  const note = (label: string) => `Claude's reading of the ${label} against the brand`;
  return {
    asset_id: image.asset_id,
    verdict: verdictFor(score, violations),
    score,
    dimensions: {
      palette: { score: Math.round(review.palette), note: note("palette") },
      light: { score: Math.round(review.light), note: note("light") },
      composition: { score: Math.round(review.composition), note: note("composition") },
      finish: { score: Math.round(review.finish), note: note("finish") },
    },
    defects: review.defects,
    reasons: [...review.reasons, ...violations.map((v) => `${v.level === "mandatory" ? "Required colour missing" : "Prohibited colour present"}: ${v.detail}.`)],
    changes: [...review.changes, ...violations.map((v) => (v.level === "mandatory" ? `Bring in ${v.rule}.` : `Remove or reduce ${v.rule}.`))],
    violations,
  };
}

export function summarize(checks: ImageCheck[]): { pass: number; review: number; off_brand: number; average: number | null } {
  const count = (v: Verdict) => checks.filter((c) => c.verdict === v).length;
  return {
    pass: count("pass"), review: count("review"), off_brand: count("off_brand"),
    average: checks.length ? Math.round(checks.reduce((s, c) => s + c.score, 0) / checks.length) : null,
  };
}
