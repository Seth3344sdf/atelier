/**
 * The next creative experiment to run (pure).
 *
 * Choice, in order:
 *  1. the visual characteristic with the largest CTR gap that has enough creatives on both sides but
 *     does NOT yet clear the significance bar, on a variable that has not been tested: promising and unproven;
 *  2. otherwise the largest gap that does clear the bar on an untested variable: confirm it causally;
 *  3. otherwise the first variable that has never been tested.
 * The budget is the spend needed for every variant to reach the impressions that detect the stated
 * relative difference in CTR (95% confidence, 80% power) at the workspace's own CTR and CPM.
 */
import type { AttributeRow } from "./attributes";
import { cpm, ctr, type Totals } from "./metrics";
import { sampleSizePerVariant } from "./stats";
import { AB_LABEL, AB_VARIABLES, TEST_DEFAULTS, type AbVariable } from "./variations";

export interface ExperimentRecommendation {
  variable: AbVariable;
  hypothesis: string;
  basis: "unproven_gap" | "confirm_gap" | "untested";
  evidence: string;
  variants_needed: number;
  /** Relative difference in CTR the test is sized to detect. */
  detectable_lift: number;
  base_ctr: number | null;
  impressions_per_variant: number | null;
  /** Total spend across variants, or null when there is no CPM to price it with. */
  budget: number | null;
  budget_note: string;
  already_tested: AbVariable[];
}

export function recommendExperiment(opts: { rows: AttributeRow[]; tested: AbVariable[]; totals: Totals; linked: number }): ExperimentRecommendation {
  const tested = new Set(opts.tested);
  const candidates = opts.rows.filter((r) => r.enough && r.variable && !tested.has(r.variable) && r.ctr.lift !== null);
  const byGap = (a: AttributeRow, b: AttributeRow) => Math.abs(b.ctr.lift!) - Math.abs(a.ctr.lift!);
  const unproven = candidates.filter((r) => !r.ctr.clears).sort(byGap)[0];
  const proven = candidates.filter((r) => r.ctr.clears).sort(byGap)[0];
  const pick = unproven ?? proven;
  const pc = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(2)}%`);

  let variable: AbVariable;
  let hypothesis: string;
  let evidence: string;
  let basis: ExperimentRecommendation["basis"];
  if (pick) {
    variable = pick.variable!;
    const up = (pick.ctr.lift ?? 0) > 0;
    basis = pick.ctr.clears ? "confirm_gap" : "unproven_gap";
    hypothesis = `${up ? "Moving toward" : "Moving away from"} "${pick.label.toLowerCase()}" raises click-through rate.`;
    evidence = `Past ads with ${pick.label.toLowerCase()} had CTR ${pc(pick.with.ctr)} (${pick.with.creatives} creatives, ${pick.with.impressions.toLocaleString("en-US")} impressions) against ${pc(pick.without.ctr)} without (${pick.without.creatives} creatives, ${pick.without.impressions.toLocaleString("en-US")} impressions). ${pick.ctr.clears ? "The gap clears the bar, but it is still a correlation: a controlled test would confirm it." : `Not conclusive (${pick.ctr.note.toLowerCase()}), which is why it is worth testing.`}`;
  } else {
    variable = AB_VARIABLES.find((v) => !tested.has(v)) ?? AB_VARIABLES[0];
    basis = "untested";
    hypothesis = `Changing the ${AB_LABEL[variable].toLowerCase()} alone changes click-through rate.`;
    evidence = opts.linked < 6
      ? `Only ${opts.linked} creative${opts.linked === 1 ? " is" : "s are"} linked to images, so there is no pattern to lean on yet. ${AB_LABEL[variable]} is the first variable you have not tested.`
      : `No visual characteristic stands out in your past ads. ${AB_LABEL[variable]} is the first variable you have not tested.`;
  }

  const base = ctr(opts.totals);
  const n = base ? sampleSizePerVariant(base, TEST_DEFAULTS.relativeLift) : null;
  const price = cpm(opts.totals);
  const variants = 2;
  const budget = n !== null && price !== null ? Math.ceil((n * variants * price) / 1000) : null;
  const lift = Math.round(TEST_DEFAULTS.relativeLift * 100);
  const budget_note = budget !== null
    ? `${variants} variants x ${n!.toLocaleString("en-US")} impressions at your average cost of ${price!.toFixed(2)} per 1,000 impressions. Sized to detect a ${lift}% relative difference in CTR from ${pc(base)}; a smaller real difference would need more.`
    : "Import results with spend and impressions to size the budget. Until then there is no baseline CTR or cost to calculate it from.";
  return {
    variable, hypothesis, basis, evidence, variants_needed: variants, detectable_lift: TEST_DEFAULTS.relativeLift,
    base_ctr: base, impressions_per_variant: n, budget, budget_note, already_tested: [...tested],
  };
}
