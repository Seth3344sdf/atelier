/**
 * First-50-brands onboarding tracker (admins only). FIXTURE DATA: these rows are examples that show
 * the shape of the tracker, not measurements of real brands. The page that shows them says so.
 * When real tracking exists, replace `PILOT_FIXTURES` with a query; the summary maths stays.
 */
export const PILOT_STEPS = ["Invited", "Brand kit", "First 20 images", "Taste profile", "First campaign", "First export", "Client review"] as const;
export const PILOT_TARGET = 50;

export interface PilotBrand {
  brand: string;
  sector: string;
  steps_completed: number;
  feedback: string;
  /** Hours the team says a campaign took before and takes now; null when they have not said. */
  hours_before: number | null;
  hours_now: number | null;
  sessions_last_30_days: number;
  approvals: number;
  decisions: number;
  willing_to_pay: "yes" | "maybe" | "no" | "not_asked";
}

export const PILOT_FIXTURES: PilotBrand[] = [
  { brand: "Example skincare brand", sector: "Beauty", steps_completed: 7, feedback: "Client review replaced a long email thread.", hours_before: 14, hours_now: 5, sessions_last_30_days: 22, approvals: 31, decisions: 38, willing_to_pay: "yes" },
  { brand: "Example coffee roaster", sector: "Food and drink", steps_completed: 6, feedback: "Wants more control over type on exports.", hours_before: 10, hours_now: 6, sessions_last_30_days: 11, approvals: 12, decisions: 19, willing_to_pay: "maybe" },
  { brand: "Example furniture studio", sector: "Home", steps_completed: 4, feedback: "Taste profile felt right after past campaigns were added.", hours_before: null, hours_now: null, sessions_last_30_days: 6, approvals: 4, decisions: 9, willing_to_pay: "maybe" },
  { brand: "Example running label", sector: "Apparel", steps_completed: 7, feedback: "Uses seasonal versions every month.", hours_before: 18, hours_now: 7, sessions_last_30_days: 27, approvals: 44, decisions: 51, willing_to_pay: "yes" },
  { brand: "Example tea company", sector: "Food and drink", steps_completed: 2, feedback: "Stalled at uploading images.", hours_before: null, hours_now: null, sessions_last_30_days: 1, approvals: 0, decisions: 0, willing_to_pay: "not_asked" },
  { brand: "Example agency (3 clients)", sector: "Agency", steps_completed: 7, feedback: "Needs presentations in their own colours: now possible.", hours_before: 20, hours_now: 9, sessions_last_30_days: 40, approvals: 58, decisions: 77, willing_to_pay: "yes" },
  { brand: "Example ceramics maker", sector: "Home", steps_completed: 5, feedback: "Product shots are the reason they stay.", hours_before: 8, hours_now: 3, sessions_last_30_days: 9, approvals: 7, decisions: 8, willing_to_pay: "no" },
];

export interface PilotSummary {
  brands: number;
  target: number;
  completed_all_steps: number;
  /** Median share of time saved among brands that reported both numbers, with how many reported. */
  time_saved: { median_percent: number | null; reported: number };
  /** Brands with at least 8 sessions in the last 30 days. */
  repeat_use: number;
  approval_rate: { percent: number | null; approvals: number; decisions: number };
  willing_to_pay: Record<PilotBrand["willing_to_pay"], number>;
}

export const REPEAT_USE_SESSIONS = 8;

export function summarizePilot(brands: PilotBrand[]): PilotSummary {
  const saved = brands.flatMap((b) => (b.hours_before && b.hours_now !== null && b.hours_before > 0 ? [1 - b.hours_now / b.hours_before] : [])).sort((a, b) => a - b);
  const mid = Math.floor(saved.length / 2);
  const median = saved.length === 0 ? null : saved.length % 2 ? saved[mid]! : (saved[mid - 1]! + saved[mid]!) / 2;
  const approvals = brands.reduce((s, b) => s + b.approvals, 0);
  const decisions = brands.reduce((s, b) => s + b.decisions, 0);
  const pay: PilotSummary["willing_to_pay"] = { yes: 0, maybe: 0, no: 0, not_asked: 0 };
  for (const b of brands) pay[b.willing_to_pay]++;
  return {
    brands: brands.length,
    target: PILOT_TARGET,
    completed_all_steps: brands.filter((b) => b.steps_completed >= PILOT_STEPS.length).length,
    time_saved: { median_percent: median === null ? null : Math.round(median * 100), reported: saved.length },
    repeat_use: brands.filter((b) => b.sessions_last_30_days >= REPEAT_USE_SESSIONS).length,
    approval_rate: { percent: decisions ? Math.round((approvals / decisions) * 100) : null, approvals, decisions },
    willing_to_pay: pay,
  };
}
