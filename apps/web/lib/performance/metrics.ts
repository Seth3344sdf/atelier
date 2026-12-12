/**
 * Totals and the ratios derived from them (pure). Rules that keep the numbers honest:
 *  - a ratio is null (shown as "not available") when its denominator is zero or its numerator was never reported;
 *  - ROAS only divides revenue by the spend of rows that reported revenue, and says how much spend that covers;
 *  - CAC uses new customers when the source reports them and otherwise falls back to conversions, labelled.
 */
export interface Totals {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  /** null when no row reported revenue. */
  revenue: number | null;
  /** Spend of the rows that reported revenue (the honest ROAS denominator). */
  spend_with_revenue: number;
  new_customers: number | null;
  spend_with_new_customers: number;
  days: number;
  first_day: string | null;
  last_day: string | null;
}

export const EMPTY_TOTALS: Totals = {
  spend: 0, impressions: 0, clicks: 0, conversions: 0, revenue: null, spend_with_revenue: 0,
  new_customers: null, spend_with_new_customers: 0, days: 0, first_day: null, last_day: null,
};

export function addTotals(a: Totals, b: Totals): Totals {
  const min = (x: string | null, y: string | null) => (x && y ? (x < y ? x : y) : x ?? y);
  const max = (x: string | null, y: string | null) => (x && y ? (x > y ? x : y) : x ?? y);
  return {
    spend: a.spend + b.spend,
    impressions: a.impressions + b.impressions,
    clicks: a.clicks + b.clicks,
    conversions: a.conversions + b.conversions,
    revenue: a.revenue === null && b.revenue === null ? null : (a.revenue ?? 0) + (b.revenue ?? 0),
    spend_with_revenue: a.spend_with_revenue + b.spend_with_revenue,
    new_customers: a.new_customers === null && b.new_customers === null ? null : (a.new_customers ?? 0) + (b.new_customers ?? 0),
    spend_with_new_customers: a.spend_with_new_customers + b.spend_with_new_customers,
    days: Math.max(a.days, b.days),
    first_day: min(a.first_day, b.first_day),
    last_day: max(a.last_day, b.last_day),
  };
}

const ratio = (n: number, d: number) => (d > 0 ? n / d : null);

export const ctr = (t: Pick<Totals, "clicks" | "impressions">) => ratio(t.clicks, t.impressions);
export const cvr = (t: Pick<Totals, "conversions" | "clicks">) => ratio(t.conversions, t.clicks);
export const cpm = (t: Pick<Totals, "spend" | "impressions">) => (t.impressions > 0 ? (t.spend / t.impressions) * 1000 : null);

export interface Cac {
  value: number | null;
  /** What the cost was divided by. "conversions" is a fallback and must be labelled in the UI. */
  basis: "new_customers" | "conversions" | null;
  /** The count behind the number (the sample size to show). */
  n: number;
}

/** Customer acquisition cost = spend / new customers; falls back to spend / conversions, labelled. */
export function cac(t: Totals): Cac {
  if (t.new_customers !== null && t.new_customers > 0) {
    return { value: t.spend_with_new_customers / t.new_customers, basis: "new_customers", n: t.new_customers };
  }
  if (t.new_customers === null && t.conversions > 0 && t.spend > 0) return { value: t.spend / t.conversions, basis: "conversions", n: t.conversions };
  return { value: null, basis: t.new_customers !== null ? "new_customers" : t.conversions > 0 ? "conversions" : null, n: t.new_customers ?? t.conversions };
}

export interface Roas {
  value: number | null;
  /** Why there is no value. */
  missing: "no_revenue_reported" | "no_spend" | null;
  /** Share of spend that has revenue reported next to it (0-1). */
  coverage: number;
}

/** Return on ad spend = revenue / spend, over the rows that reported revenue. */
export function roas(t: Totals): Roas {
  if (t.revenue === null) return { value: null, missing: "no_revenue_reported", coverage: 0 };
  if (!(t.spend_with_revenue > 0)) return { value: null, missing: "no_spend", coverage: 0 };
  return { value: t.revenue / t.spend_with_revenue, missing: null, coverage: t.spend > 0 ? Math.min(1, t.spend_with_revenue / t.spend) : 1 };
}

export const fmtMoney = (v: number | null | undefined, currency = "USD") =>
  v === null || v === undefined ? "n/a" : new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: v >= 1000 ? 0 : 2 }).format(v);
export const fmtPct = (v: number | null | undefined, digits = 2) => (v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(digits)}%`);
export const fmtInt = (v: number | null | undefined) => (v === null || v === undefined ? "n/a" : Math.round(v).toLocaleString("en-US"));
export const fmtX = (v: number | null | undefined) => (v === null || v === undefined ? "n/a" : `${v.toFixed(2)}x`);
