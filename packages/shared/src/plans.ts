/** Plans, credit costs and top-ups. 1 credit = 1 standard image. */
export type PlanId = "free" | "creator" | "pro" | "team";

export interface Plan {
  id: PlanId;
  name: string;
  priceMonthlyUsd: number;
  perSeat: boolean;
  monthlyCredits: number;
  /** Stripe price id is read from env at runtime: STRIPE_PRICE_<ID>. */
  stripePriceEnv: string | null;
  maxBoards: number | null;
  maxAssets: number | null;
  maxSeats: number | null;
  features: string[];
}

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    priceMonthlyUsd: 0,
    perSeat: false,
    monthlyCredits: 10,
    stripePriceEnv: null,
    maxBoards: 3,
    maxAssets: 300,
    maxSeats: 1,
    features: ["300 saved images", "3 boards", "10 credits / month", "Brand Taste Profile"],
  },
  creator: {
    id: "creator",
    name: "Creator",
    priceMonthlyUsd: 12,
    perSeat: false,
    monthlyCredits: 100,
    stripePriceEnv: "STRIPE_PRICE_CREATOR",
    maxBoards: null,
    maxAssets: 5000,
    maxSeats: 1,
    features: ["5,000 saved images", "Unlimited boards", "100 credits / month", "All export sizes"],
  },
  pro: {
    id: "pro",
    name: "Pro",
    priceMonthlyUsd: 39,
    perSeat: false,
    monthlyCredits: 400,
    stripePriceEnv: "STRIPE_PRICE_PRO",
    maxBoards: null,
    maxAssets: 50000,
    maxSeats: 3,
    features: ["50,000 saved images", "400 credits / month", "Everything in Creator", "Up to 3 members"],
  },
  team: {
    id: "team",
    name: "Team",
    priceMonthlyUsd: 29,
    perSeat: true,
    monthlyCredits: 300,
    stripePriceEnv: "STRIPE_PRICE_TEAM",
    maxBoards: null,
    maxAssets: null,
    maxSeats: null,
    features: ["Unlimited images", "300 credits / seat / month", "Realtime boards", "Roles"],
  },
};

export const CREDIT_TOPUPS = [
  { id: "topup_100", credits: 100, priceUsd: 10, stripePriceEnv: "STRIPE_PRICE_TOPUP_100" },
  { id: "topup_500", credits: 500, priceUsd: 45, stripePriceEnv: "STRIPE_PRICE_TOPUP_500" },
] as const;
export type TopupId = (typeof CREDIT_TOPUPS)[number]["id"];

export type GenerationKind =
  | "generate"
  | "edit"
  | "inpaint"
  | "expand"
  | "remove_bg"
  | "upscale"
  | "variation";

/** Credits per output image. */
export const CREDIT_COST: Record<GenerationKind, number> = {
  generate: 1,
  variation: 1,
  edit: 1,
  inpaint: 1,
  expand: 1,
  remove_bg: 1,
  upscale: 2,
};

/** Drafts (fast Flux) cost half; totals round up. */
export function creditsFor(kind: GenerationKind, outputs: number, quality: "draft" | "final"): number {
  if (outputs < 1 || !Number.isInteger(outputs)) throw new Error("outputs must be a positive integer");
  const per = CREDIT_COST[kind];
  const raw = quality === "draft" && (kind === "generate" || kind === "variation") ? (per * outputs) / 2 : per * outputs;
  return Math.ceil(raw);
}

export function monthlyCreditsFor(plan: PlanId, seats: number): number {
  const p = PLANS[plan];
  return p.perSeat ? p.monthlyCredits * Math.max(1, seats) : p.monthlyCredits;
}

/** Founding brands: 6 months free, then 50% off for life (Stripe coupon). */
export const FOUNDING = {
  maxBrands: 50,
  freeMonths: 6,
  lifetimeDiscountPercent: 50,
  couponEnv: "STRIPE_COUPON_FOUNDING",
} as const;
