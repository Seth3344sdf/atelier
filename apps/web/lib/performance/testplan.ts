/**
 * Campaign test plans with explicit spending controls (pure).
 *
 * A plan always has a daily cap, a total cap and an end date. Atelier never spends beyond them:
 *  - allowedSpend() is the most that may still be spent today (0 after the end date or at a cap);
 *  - evaluateStop() says when the whole test must stop (total cap, end date) and which variants
 *    to pause (cost per conversion above the limit, or CTR below the floor, only after the minimum
 *    impressions so a slow first hour does not kill a variant);
 *  - confirmCap() is the launch gate: the person must type the total cap exactly.
 */
import { toCsv } from "./csv";

export interface StopRules {
  /** Pause a variant whose cost per conversion is above this, once it has min_impressions. */
  max_cost_per_conversion?: number | null;
  /** Pause a variant whose CTR is below this (0-1), once it has min_impressions. */
  min_ctr?: number | null;
  min_impressions: number;
}
export interface PlanVariant {
  label: string;
  asset_id?: string | null;
  note?: string;
}
export interface Plan {
  name: string;
  platform: "meta" | "tiktok" | "google";
  variants: PlanVariant[];
  currency: string;
  daily_cap: number;
  total_cap: number;
  end_date: string;
  stop_rules: StopRules;
}
export interface PlanState {
  today: string;
  spend_total: number;
  spend_today: number;
  variants: { label: string; spend: number; impressions: number; clicks: number; conversions: number }[];
}

export function validatePlan(p: Plan, today: string): string[] {
  const errors: string[] = [];
  if (p.variants.length < 2) errors.push("A test needs at least two variants.");
  if (p.variants.length > 6) errors.push("Keep a test to six variants or fewer.");
  if (!(p.daily_cap > 0)) errors.push("Set a daily cap above zero.");
  if (!(p.total_cap > 0)) errors.push("Set a total cap above zero.");
  if (p.total_cap < p.daily_cap) errors.push("The total cap cannot be lower than the daily cap.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.end_date) || p.end_date <= today) errors.push("The end date must be after today.");
  if (p.stop_rules.min_ctr != null && !(p.stop_rules.min_ctr > 0 && p.stop_rules.min_ctr < 1)) errors.push("The CTR floor must be between 0% and 100%.");
  if (p.stop_rules.max_cost_per_conversion != null && !(p.stop_rules.max_cost_per_conversion > 0)) errors.push("The cost-per-conversion limit must be above zero.");
  if (!(p.stop_rules.min_impressions >= 0)) errors.push("Minimum impressions cannot be negative.");
  return errors;
}

/** The most that may still be spent today. Never negative; zero once any hard limit is reached. */
export function allowedSpend(p: Pick<Plan, "daily_cap" | "total_cap" | "end_date">, s: Pick<PlanState, "today" | "spend_total" | "spend_today">): number {
  if (s.today > p.end_date) return 0;
  const left = Math.min(p.daily_cap - s.spend_today, p.total_cap - s.spend_total);
  return Math.max(0, Math.round(left * 100) / 100);
}

export interface StopDecision {
  /** Stop the whole test now. */
  stop: boolean;
  reasons: string[];
  pause_variants: { label: string; reason: string }[];
  allowed_today: number;
}

export function evaluateStop(p: Plan, s: PlanState): StopDecision {
  const reasons: string[] = [];
  if (s.spend_total >= p.total_cap) reasons.push(`Total cap reached (${s.spend_total.toFixed(2)} of ${p.total_cap.toFixed(2)} ${p.currency}).`);
  if (s.today > p.end_date) reasons.push(`End date ${p.end_date} has passed.`);
  const pause: StopDecision["pause_variants"] = [];
  for (const v of s.variants) {
    if (v.impressions < p.stop_rules.min_impressions) continue;
    const cpa = v.conversions > 0 ? v.spend / v.conversions : null;
    const limit = p.stop_rules.max_cost_per_conversion;
    if (limit != null && ((cpa !== null && cpa > limit) || (cpa === null && v.spend > limit))) {
      pause.push({ label: v.label, reason: cpa !== null ? `Cost per conversion ${cpa.toFixed(2)} is above the ${limit.toFixed(2)} limit.` : `Spent ${v.spend.toFixed(2)} with no conversion, above the ${limit.toFixed(2)} limit.` });
      continue;
    }
    const floor = p.stop_rules.min_ctr;
    if (floor != null && v.impressions > 0 && v.clicks / v.impressions < floor) {
      pause.push({ label: v.label, reason: `CTR ${((v.clicks / v.impressions) * 100).toFixed(2)}% is below the ${(floor * 100).toFixed(2)}% floor after ${v.impressions.toLocaleString("en-US")} impressions.` });
    }
  }
  const active = s.variants.filter((v) => !pause.some((x) => x.label === v.label));
  if (s.variants.length > 0 && active.length < 2 && reasons.length === 0) reasons.push("Fewer than two variants are still running, so there is nothing left to compare.");
  return { stop: reasons.length > 0, reasons, pause_variants: pause, allowed_today: reasons.length > 0 ? 0 : allowedSpend(p, s) };
}

/** Launch gate: what the person typed must equal the plan's total cap to the cent. */
export function confirmCap(typed: string, plan: Pick<Plan, "total_cap">): boolean {
  const cleaned = typed.replace(/[\s,$€£]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return false;
  return Math.round(Number(cleaned) * 100) === Math.round(plan.total_cap * 100);
}

export function planCsv(p: Plan): string {
  const per = Math.floor((p.daily_cap / p.variants.length) * 100) / 100;
  return toCsv([
    ["test_name", "platform", "variant", "variant_note", "daily_budget_per_variant", "daily_cap", "total_cap", "currency", "end_date", "max_cost_per_conversion", "min_ctr", "min_impressions_before_rules"],
    ...p.variants.map((v) => [p.name, p.platform, v.label, v.note ?? "", per, p.daily_cap, p.total_cap, p.currency, p.end_date,
      p.stop_rules.max_cost_per_conversion ?? "", p.stop_rules.min_ctr ?? "", p.stop_rules.min_impressions]),
  ]);
}

export function planChecklist(p: Plan): string[] {
  const per = Math.floor((p.daily_cap / p.variants.length) * 100) / 100;
  const r = p.stop_rules;
  return [
    `Create one campaign named "${p.name}" with a campaign spending limit of ${p.total_cap.toFixed(2)} ${p.currency}.`,
    `Add ${p.variants.length} ad sets with the same audience and placement, one variant each: ${p.variants.map((v) => v.label).join("; ")}.`,
    `Give each ad set a daily budget of ${per.toFixed(2)} ${p.currency} (${p.daily_cap.toFixed(2)} ${p.currency} a day in total).`,
    `Set the end date to ${p.end_date} on every ad set.`,
    r.max_cost_per_conversion != null || r.min_ctr != null
      ? `Add automated rules that pause an ad set after ${r.min_impressions.toLocaleString("en-US")} impressions when ${[r.max_cost_per_conversion != null ? `cost per conversion is above ${r.max_cost_per_conversion.toFixed(2)} ${p.currency}` : null, r.min_ctr != null ? `CTR is below ${(r.min_ctr * 100).toFixed(2)}%` : null].filter(Boolean).join(" or ")}.`
      : "No per-variant pause rules were set; the caps and end date still apply.",
    "Keep each ad's name unchanged so the results match these images when you import them back into Atelier.",
  ];
}
