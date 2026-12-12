/**
 * Variations and A/B variants (pure parts). Generation itself goes through lib/generation.ts
 * (see ./generate.ts); this file only decides what to ask for.
 */
import { sampleSizePerVariant } from "./stats";
import type { AttributeRow } from "./attributes";

export const AB_VARIABLES = ["background", "crop", "light", "colour", "headline_area"] as const;
export type AbVariable = (typeof AB_VARIABLES)[number];
export const AB_LABEL: Record<AbVariable, string> = {
  background: "Background",
  crop: "Crop",
  light: "Light",
  colour: "Colour",
  headline_area: "Headline area",
};

const KEEP: Record<AbVariable, string> = {
  background: "Keep the subject, its position and scale, the crop, the lighting on the subject and the colours of the subject exactly as they are.",
  crop: "Keep the subject, background, lighting and colours exactly as they are; only the framing changes.",
  light: "Keep the subject, background, crop and colours exactly as they are; only the lighting changes.",
  colour: "Keep the subject, background layout, crop and lighting exactly as they are; only the colour treatment changes.",
  headline_area: "Keep the subject, lighting and colours exactly as they are. Add no text or letters: only make room for a headline.",
};

/** The options offered for each variable. Each becomes one variant; the original is the control. */
export const AB_OPTIONS: Record<AbVariable, { label: string; change: string }[]> = {
  background: [
    { label: "Plain studio backdrop", change: "Replace the background with a plain, seamless studio backdrop in a neutral tone from the brand palette." },
    { label: "Real-world setting", change: "Replace the background with a believable real-world setting that suits the product, softly out of focus." },
    { label: "Dark backdrop", change: "Replace the background with a deep, near-black backdrop." },
  ],
  crop: [
    { label: "Tighter crop", change: "Reframe much tighter on the main subject so it fills most of the frame." },
    { label: "Wider with space", change: "Reframe wider so the subject is smaller with generous empty space around it." },
    { label: "Off-centre", change: "Reframe so the subject sits on the left third of the frame." },
  ],
  light: [
    { label: "Soft daylight", change: "Relight the scene with soft, diffused natural daylight." },
    { label: "Hard directional light", change: "Relight the scene with one hard directional key light and crisp shadows." },
    { label: "Warm low sun", change: "Relight the scene with warm, low-angle evening sunlight." },
  ],
  colour: [
    { label: "Warmer", change: "Shift the overall colour treatment warmer." },
    { label: "Cooler", change: "Shift the overall colour treatment cooler." },
    { label: "Muted", change: "Reduce saturation for a muted, tonal colour treatment." },
  ],
  headline_area: [
    { label: "Space at the top", change: "Recompose so the top third of the frame is calm, uncluttered space where a headline could sit." },
    { label: "Space at the bottom", change: "Recompose so the bottom third of the frame is calm, uncluttered space where a headline could sit." },
    { label: "Space on the left", change: "Recompose so the left half of the frame is calm, uncluttered space where a headline could sit." },
  ],
};

/** The edit instruction for one variant: change one thing, hold everything else. */
export function abInstruction(variable: AbVariable, optionIndex: number): { label: string; prompt: string } {
  const opt = AB_OPTIONS[variable][optionIndex];
  if (!opt) throw new Error("unknown variant option");
  return { label: opt.label, prompt: `${opt.change} ${KEEP[variable]} Change nothing else.` };
}

/** Variant names: "<Creative> / <variable> / A (control)", "... / B plain studio backdrop". */
export function variantName(base: string, variable: AbVariable, index: number, label: string): string {
  const letter = String.fromCharCode(65 + index);
  return `${base} / ${AB_LABEL[variable].toLowerCase()} / ${letter} ${index === 0 ? "(control)" : label.toLowerCase()}`;
}

export interface SplitPlan {
  /** Percent of budget per variant, control first; sums to 100. */
  split: number[];
  /** Impressions each variant needs before reading the result, or null when there is no baseline. */
  impressions_per_variant: number | null;
  detectable_lift: number;
  base_ctr: number | null;
  stopping_rule: string;
}

export const TEST_DEFAULTS = { relativeLift: 0.2, maxDays: 14, fallbackImpressions: 10_000 } as const;

/** Equal split, and a stopping rule sized to detect a 20% relative difference in CTR. */
export function splitAndStop(variants: number, baseCtr: number | null): SplitPlan {
  const even = Math.floor(100 / variants);
  const split = Array.from({ length: variants }, (_, i) => (i === 0 ? 100 - even * (variants - 1) : even));
  const n = baseCtr ? sampleSizePerVariant(baseCtr, TEST_DEFAULTS.relativeLift) : null;
  const lift = Math.round(TEST_DEFAULTS.relativeLift * 100);
  const stopping_rule = n
    ? `Split budget evenly and run until every variant has ${n.toLocaleString("en-US")} impressions (enough to detect a ${lift}% relative difference in CTR from your ${(baseCtr! * 100).toFixed(2)}% baseline, at 95% confidence and 80% power) or ${TEST_DEFAULTS.maxDays} days have passed, whichever comes first. Do not stop early because one variant is ahead.`
    : `Split budget evenly and run until every variant has at least ${TEST_DEFAULTS.fallbackImpressions.toLocaleString("en-US")} impressions or ${TEST_DEFAULTS.maxDays} days have passed. There is no CTR baseline for this workspace yet, so the sample size is a rule of thumb, not a calculation. Do not stop early because one variant is ahead.`;
  return { split, impressions_per_variant: n, detectable_lift: TEST_DEFAULTS.relativeLift, base_ctr: baseCtr, stopping_rule };
}

export interface VariationProposal {
  title: string;
  keep: string;
  change: string;
  why: string;
  /** The instruction sent to the generator (variation mode, brand taste on). */
  prompt: string;
}

/** Minimum evidence before a creative counts as a top performer worth varying. */
export const TOP_PERFORMER = { minImpressions: 2000, minClicks: 20 } as const;

export function isTopPerformer(c: { impressions: number; clicks: number; ctr: number | null }, workspaceCtr: number | null): boolean {
  return c.impressions >= TOP_PERFORMER.minImpressions && c.clicks >= TOP_PERFORMER.minClicks && c.ctr !== null && workspaceCtr !== null && c.ctr >= workspaceCtr;
}

/**
 * Three proposals without Claude: one per variable, preferring variables where the attribute table
 * shows a gap, and always saying which evidence (if any) the suggestion rests on.
 */
export function localProposals(creative: { name: string; attrs: Record<string, boolean | null> }, rows: AttributeRow[]): VariationProposal[] {
  const out: VariationProposal[] = [];
  const used = new Set<AbVariable>();
  const ranked = rows.filter((r) => r.enough && r.variable && r.ctr.lift !== null).sort((a, b) => Math.abs(b.ctr.lift!) - Math.abs(a.ctr.lift!));
  for (const r of ranked) {
    if (out.length >= 3 || used.has(r.variable!)) continue;
    const hasIt = creative.attrs[r.key];
    const better = (r.ctr.lift ?? 0) > 0;
    // Only propose moving toward the better-performing side.
    if (hasIt === null || hasIt === better) continue;
    used.add(r.variable!);
    const opt = AB_OPTIONS[r.variable!][0]!;
    const evidence = `${r.label} ads had ${Math.abs(r.ctr.lift! * 100).toFixed(0)}% ${better ? "higher" : "lower"} CTR across ${r.with.creatives} creatives against ${r.without.creatives} (${r.ctr.clears ? "clears the bar" : "not conclusive"}; correlation).`;
    out.push({
      title: `${AB_LABEL[r.variable!]}: ${better ? `toward "${r.label.toLowerCase()}"` : `away from "${r.label.toLowerCase()}"`}`,
      keep: KEEP[r.variable!].replace(/ exactly as they are.*$/, "").replace(/^Keep the /, "The "),
      change: better ? `Move the ${AB_LABEL[r.variable!].toLowerCase()} toward ${r.label.toLowerCase()}.` : `Move the ${AB_LABEL[r.variable!].toLowerCase()} away from ${r.label.toLowerCase()}.`,
      why: evidence,
      prompt: `${better ? `Rework the ${AB_LABEL[r.variable!].toLowerCase()} so the image reads as: ${r.label.toLowerCase()}.` : `Rework the ${AB_LABEL[r.variable!].toLowerCase()} so the image no longer reads as: ${r.label.toLowerCase()}. ${opt.change}`} ${KEEP[r.variable!]}`,
    });
  }
  for (const v of AB_VARIABLES) {
    if (out.length >= 3) break;
    if (used.has(v)) continue;
    used.add(v);
    const opt = AB_OPTIONS[v][0]!;
    out.push({
      title: `${AB_LABEL[v]}: ${opt.label.toLowerCase()}`,
      keep: KEEP[v].replace(/ exactly as they are.*$/, "").replace(/^Keep the /, "The "),
      change: opt.change,
      why: "No evidence from your past ads points either way on this yet, so this is an exploration, not a prediction.",
      prompt: `${opt.change} ${KEEP[v]}`,
    });
  }
  return out;
}
