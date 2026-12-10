import "server-only";
import Stripe from "stripe";
import { z } from "zod";
import { PLANS, CREDIT_TOPUPS, FOUNDING, monthlyCreditsFor, type PlanId, type TopupId } from "@atelier/shared";
import { env } from "./env";
import { serviceDb, asUser, type TxSql } from "./db";
import { adjustCredits } from "./credits";
import { HttpError, badRequest } from "./http";
import type { Workspace } from "./workspace";

/**
 * Billing (Stripe). Everything is optional: without STRIPE_SECRET_KEY the
 * Settings → Billing tab shows plans and the credit ledger, and checkout
 * answers 503 "billing_not_configured".
 *
 * Credits only ever change through adjust_credits(); every Stripe-driven
 * change carries the Stripe event id, and stripe_events records each event
 * once, so webhook retries are no-ops.
 */

type PaidPlan = Exclude<PlanId, "free">;
const PAID_PLANS = ["creator", "pro", "team"] as const satisfies readonly PaidPlan[];
const TOPUP_IDS = CREDIT_TOPUPS.map((t) => t.id) as [TopupId, ...TopupId[]];

let client: Stripe | null | undefined;

export function stripe(): Stripe | null {
  if (client !== undefined) return client;
  const key = env().STRIPE_SECRET_KEY;
  client = key ? new Stripe(key, { timeout: 20_000, maxNetworkRetries: 2, appInfo: { name: "Atelier" } }) : null;
  return client;
}

/** Test hook: forget the cached client after env changes. */
export function resetStripeClient() {
  client = undefined;
}

function priceFor(plan: PaidPlan): string | undefined {
  return env()[PLANS[plan].stripePriceEnv as "STRIPE_PRICE_CREATOR" | "STRIPE_PRICE_PRO" | "STRIPE_PRICE_TEAM"];
}

function topupPrice(id: TopupId): string | undefined {
  const t = CREDIT_TOPUPS.find((x) => x.id === id)!;
  return env()[t.stripePriceEnv as "STRIPE_PRICE_TOPUP_100" | "STRIPE_PRICE_TOPUP_500"];
}

/** Reverse map a Stripe price id to our plan. */
export function planForPrice(priceId: string | null | undefined): PaidPlan | null {
  if (!priceId) return null;
  return PAID_PLANS.find((p) => priceFor(p) === priceId) ?? null;
}

export interface BillingConfig {
  configured: boolean;
  webhook: boolean;
  plans: Record<PaidPlan, boolean>;
  topups: Record<TopupId, boolean>;
  founding_coupon: boolean;
}

export function billingConfig(): BillingConfig {
  const configured = Boolean(env().STRIPE_SECRET_KEY);
  return {
    configured,
    webhook: Boolean(env().STRIPE_WEBHOOK_SECRET),
    plans: { creator: configured && !!priceFor("creator"), pro: configured && !!priceFor("pro"), team: configured && !!priceFor("team") },
    topups: Object.fromEntries(CREDIT_TOPUPS.map((t) => [t.id, configured && !!topupPrice(t.id)])) as Record<TopupId, boolean>,
    founding_coupon: Boolean(env().STRIPE_COUPON_FOUNDING),
  };
}

const notConfigured = (what = "Billing") =>
  new HttpError(503, "billing_not_configured", `${what} is not configured on this server. Set the STRIPE_* variables in .env.local.`);

/** Founding slots are limited to FOUNDING.maxBrands workspaces. */
export async function foundingSlotsLeft(): Promise<number> {
  const [r] = await serviceDb()<{ n: number }[]>`select count(*)::int as n from workspaces where founding_member`;
  return Math.max(0, FOUNDING.maxBrands - (r?.n ?? 0));
}

export function isFoundingActive(ws: Pick<Workspace, "founding_member" | "founding_expires_at">, now = new Date()): boolean {
  return ws.founding_member && !!ws.founding_expires_at && ws.founding_expires_at.getTime() > now.getTime();
}

async function ensureCustomer(s: Stripe, ws: Workspace, email: string): Promise<string> {
  const [row] = await serviceDb()<{ stripe_customer_id: string | null }[]>`select stripe_customer_id from workspaces where id = ${ws.id}`;
  if (row?.stripe_customer_id) return row.stripe_customer_id;
  const customer = await s.customers.create(
    { email, name: ws.name, metadata: { workspace_id: ws.id } },
    { idempotencyKey: `customer:${ws.id}` },
  );
  await serviceDb()`update workspaces set stripe_customer_id = ${customer.id} where id = ${ws.id} and stripe_customer_id is null`;
  const [after] = await serviceDb()<{ stripe_customer_id: string }[]>`select stripe_customer_id from workspaces where id = ${ws.id}`;
  return after!.stripe_customer_id;
}

export type CheckoutItem = { kind: "plan"; plan: PaidPlan } | { kind: "topup"; topup: TopupId };

export const checkoutRequestSchema = z.object({
  workspace_id: z.string().uuid(),
  item: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("plan"), plan: z.enum(PAID_PLANS) }),
    z.object({ kind: z.literal("topup"), topup: z.enum(TOPUP_IDS) }),
  ]),
});

/**
 * Hosted Stripe Checkout. Founding brands get a trial that runs until
 * founding_expires_at (6 months free) and the lifetime 50% coupon.
 * Existing subscribers are sent to the portal to change plans.
 */
export async function createCheckout(ws: Workspace, user: { id: string; email: string }, item: CheckoutItem): Promise<{ url: string; via: "checkout" | "portal" }> {
  const s = stripe();
  if (!s) throw notConfigured();
  const base = `${env().APP_URL}/w/${ws.slug}/settings?tab=billing`;

  if (item.kind === "plan") {
    const price = priceFor(item.plan);
    if (!price) throw notConfigured(`The ${PLANS[item.plan].name} plan`);
    const [cur] = await serviceDb()<{ stripe_subscription_id: string | null }[]>`select stripe_subscription_id from workspaces where id = ${ws.id}`;
    if (cur?.stripe_subscription_id) return { url: await createPortal(ws), via: "portal" };

    const customer = await ensureCustomer(s, ws, user.email);
    const [m] = await serviceDb()<{ n: number }[]>`select count(*)::int as n from workspace_members where workspace_id = ${ws.id}`;
    const quantity = PLANS[item.plan].perSeat ? Math.max(1, m?.n ?? 1) : 1;
    const meta = { workspace_id: ws.id, plan: item.plan };
    const founding = isFoundingActive(ws);
    const coupon = env().STRIPE_COUPON_FOUNDING;
    // Stripe needs a trial end at least 48h out.
    const trialEnd = founding && ws.founding_expires_at && ws.founding_expires_at.getTime() - Date.now() > 49 * 3600_000
      ? Math.floor(ws.founding_expires_at.getTime() / 1000)
      : undefined;
    const session = await s.checkout.sessions.create({
      mode: "subscription",
      customer,
      client_reference_id: ws.id,
      line_items: [{ price, quantity }],
      metadata: meta,
      subscription_data: { metadata: meta, ...(trialEnd ? { trial_end: trialEnd } : {}) },
      ...(ws.founding_member && coupon ? { discounts: [{ coupon }] } : { allow_promotion_codes: true }),
      success_url: `${base}&checkout=success`,
      cancel_url: `${base}&checkout=cancelled`,
    });
    if (!session.url) throw new HttpError(502, "stripe_error", "Stripe did not return a checkout URL");
    return { url: session.url, via: "checkout" };
  }

  const price = topupPrice(item.topup);
  if (!price) throw notConfigured("Credit top-ups");
  const customer = await ensureCustomer(s, ws, user.email);
  const session = await s.checkout.sessions.create({
    mode: "payment",
    customer,
    client_reference_id: ws.id,
    line_items: [{ price, quantity: 1 }],
    metadata: { workspace_id: ws.id, topup_id: item.topup },
    payment_intent_data: { metadata: { workspace_id: ws.id, topup_id: item.topup } },
    success_url: `${base}&checkout=success`,
    cancel_url: `${base}&checkout=cancelled`,
  });
  if (!session.url) throw new HttpError(502, "stripe_error", "Stripe did not return a checkout URL");
  return { url: session.url, via: "checkout" };
}

export async function createPortal(ws: Workspace): Promise<string> {
  const s = stripe();
  if (!s) throw notConfigured();
  const [row] = await serviceDb()<{ stripe_customer_id: string | null }[]>`select stripe_customer_id from workspaces where id = ${ws.id}`;
  if (!row?.stripe_customer_id) throw badRequest("This workspace has no billing account yet. Choose a plan first.");
  const portal = await s.billingPortal.sessions.create({
    customer: row.stripe_customer_id,
    return_url: `${env().APP_URL}/w/${ws.slug}/settings?tab=billing`,
  });
  return portal.url;
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

const metaSchema = z.object({
  workspace_id: z.string().uuid().optional(),
  plan: z.enum(PAID_PLANS).optional(),
  topup_id: z.enum(TOPUP_IDS).optional(),
});

const idOf = (v: string | { id: string } | null | undefined): string | null => (v == null ? null : typeof v === "string" ? v : v.id);

async function workspaceFor(tx: TxSql, opts: { workspaceId?: string; customerId?: string | null }): Promise<{ id: string; plan: PlanId; seats: number } | null> {
  if (opts.workspaceId) {
    const [w] = await tx<{ id: string; plan: PlanId; seats: number }[]>`select id, plan, seats from workspaces where id = ${opts.workspaceId} for update`;
    if (w) return w;
  }
  if (opts.customerId) {
    const [w] = await tx<{ id: string; plan: PlanId; seats: number }[]>`select id, plan, seats from workspaces where stripe_customer_id = ${opts.customerId} for update`;
    if (w) return w;
  }
  return null;
}

const ACTIVE = new Set<Stripe.Subscription.Status>(["active", "trialing", "past_due"]);

async function applySubscription(tx: TxSql, sub: Stripe.Subscription): Promise<"processed" | "ignored"> {
  const meta = metaSchema.parse(sub.metadata ?? {});
  const ws = await workspaceFor(tx, { workspaceId: meta.workspace_id, customerId: idOf(sub.customer) });
  if (!ws) return "ignored";
  const item = sub.items.data[0];
  const plan = planForPrice(item?.price.id) ?? meta.plan ?? null;
  if (ACTIVE.has(sub.status) && plan) {
    await tx`update workspaces set plan = ${plan}, seats = ${Math.max(1, item?.quantity ?? 1)},
      stripe_subscription_id = ${sub.id}, stripe_customer_id = coalesce(stripe_customer_id, ${idOf(sub.customer)}),
      plan_renews_at = ${new Date(sub.current_period_end * 1000)}
      where id = ${ws.id}`;
  } else if (!ACTIVE.has(sub.status)) {
    await tx`update workspaces set plan = 'free', seats = 1, stripe_subscription_id = null, plan_renews_at = null
      where id = ${ws.id} and (stripe_subscription_id = ${sub.id} or stripe_subscription_id is null)`;
  }
  return "processed";
}

export type WebhookResult = "processed" | "duplicate" | "ignored";

/**
 * Handle one verified Stripe event. Runs in a single transaction with the
 * stripe_events insert, so a failure rolls back and Stripe's retry starts
 * clean; a retry of a processed event is a no-op ("duplicate").
 */
export async function handleStripeEvent(event: Stripe.Event): Promise<WebhookResult> {
  return serviceDb().begin(async (tx) => {
    const ins = await tx`insert into stripe_events (id, type) values (${event.id}, ${event.type}) on conflict (id) do nothing returning id`;
    if (ins.length === 0) return "duplicate" as const;

    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded": {
        const session = event.data.object;
        const meta = metaSchema.parse(session.metadata ?? {});
        const ws = await workspaceFor(tx, { workspaceId: meta.workspace_id ?? session.client_reference_id ?? undefined, customerId: idOf(session.customer) });
        if (!ws) return "ignored" as const;
        if (session.mode === "payment" && meta.topup_id) {
          if (session.payment_status !== "paid") return "ignored" as const;
          const topup = CREDIT_TOPUPS.find((t) => t.id === meta.topup_id)!;
          await adjustCredits(ws.id, topup.credits, `topup:${topup.id}`, { stripeEventId: event.id, tx });
          return "processed" as const;
        }
        if (session.mode === "subscription") {
          await tx`update workspaces set stripe_customer_id = coalesce(stripe_customer_id, ${idOf(session.customer)}),
            stripe_subscription_id = ${idOf(session.subscription)}, plan = ${meta.plan ?? ws.plan}
            where id = ${ws.id}`;
          return "processed" as const;
        }
        return "ignored" as const;
      }

      case "invoice.paid": {
        const invoice = event.data.object;
        const reason = invoice.billing_reason;
        if (reason !== "subscription_create" && reason !== "subscription_cycle") return "ignored" as const;
        const line = invoice.lines.data.find((l) => l.price && planForPrice(l.price.id)) ?? invoice.lines.data[0];
        const meta = metaSchema.parse(invoice.subscription_details?.metadata ?? {});
        const ws = await workspaceFor(tx, { workspaceId: meta.workspace_id, customerId: idOf(invoice.customer) });
        if (!ws) return "ignored" as const;
        const plan = planForPrice(line?.price?.id) ?? meta.plan ?? (ws.plan === "free" ? null : ws.plan);
        if (!plan) return "ignored" as const;
        const seats = Math.max(1, line?.quantity ?? ws.seats);
        // A founding brand starting its free trial ($0 first invoice) may already have this month's credits from grantMonthlyCredits.
        const [recent] = invoice.amount_paid === 0
          ? await tx<{ n: number }[]>`select count(*)::int as n from credit_ledger where workspace_id = ${ws.id}
              and reason like 'grant:monthly:%' and reason not like 'grant:monthly:free%' and created_at > now() - interval '30 days'`
          : [{ n: 0 }];
        if (!recent || recent.n === 0) {
          await adjustCredits(ws.id, monthlyCreditsFor(plan, seats), `grant:monthly:${plan}`, { stripeEventId: event.id, tx });
        }
        await tx`update workspaces set plan = ${plan}, seats = ${seats},
          plan_renews_at = ${line?.period?.end ? new Date(line.period.end * 1000) : null},
          stripe_customer_id = coalesce(stripe_customer_id, ${idOf(invoice.customer)})
          where id = ${ws.id}`;
        return "processed" as const;
      }

      case "customer.subscription.created":
      case "customer.subscription.updated":
      case "customer.subscription.deleted":
        return applySubscription(tx, event.data.object);

      default:
        return "ignored" as const;
    }
  });
}

// ---------------------------------------------------------------------------
// Read model for Settings → Billing
// ---------------------------------------------------------------------------

export interface LedgerRow {
  id: string;
  delta: number;
  balance_after: number;
  reason: string;
  created_at: string;
}

export interface BillingView {
  plan: PlanId;
  seats: number;
  credits: number;
  plan_renews_at: string | null;
  founding_member: boolean;
  founding_expires_at: string | null;
  founding_active: boolean;
  has_billing_account: boolean;
  has_subscription: boolean;
  monthly_credits: number;
  ledger: LedgerRow[];
  usage_30d: { generated: number; spent: number };
  config: BillingConfig;
}

export async function readBilling(userId: string, workspaceId: string): Promise<BillingView> {
  return asUser(userId, async (tx) => {
    const [ws] = await tx<{
      plan: PlanId; seats: number; credits_balance: number; plan_renews_at: Date | null;
      founding_member: boolean; founding_expires_at: Date | null; has_customer: boolean; has_sub: boolean;
    }[]>`select plan, seats, credits_balance, plan_renews_at, founding_member, founding_expires_at,
           (stripe_customer_id is not null) as has_customer, (stripe_subscription_id is not null) as has_sub
         from workspaces where id = ${workspaceId}`;
    if (!ws) throw new HttpError(404, "not_found", "Workspace not found");
    const ledger = await tx<{ id: string; delta: number; balance_after: number; reason: string; created_at: Date }[]>`
      select id, delta, balance_after, reason, created_at from credit_ledger
      where workspace_id = ${workspaceId} and delta <> 0 order by created_at desc limit 50`;
    const [usage] = await tx<{ generated: number; spent: number }[]>`
      select
        (select count(*)::int from assets where workspace_id = ${workspaceId} and origin = 'generated' and created_at > now() - interval '30 days') as generated,
        (select coalesce(-sum(delta), 0)::int from credit_ledger where workspace_id = ${workspaceId} and delta < 0 and created_at > now() - interval '30 days') as spent`;
    return {
      plan: ws.plan,
      seats: ws.seats,
      credits: ws.credits_balance,
      plan_renews_at: ws.plan_renews_at?.toISOString() ?? null,
      founding_member: ws.founding_member,
      founding_expires_at: ws.founding_expires_at?.toISOString() ?? null,
      founding_active: isFoundingActive(ws),
      has_billing_account: ws.has_customer,
      has_subscription: ws.has_sub,
      monthly_credits: monthlyCreditsFor(ws.plan, ws.seats),
      ledger: ledger.map((l) => ({ ...l, created_at: l.created_at.toISOString() })),
      usage_30d: usage ?? { generated: 0, spent: 0 },
      config: billingConfig(),
    };
  });
}

/**
 * Team plan is billed per seat: keep the Stripe quantity equal to the member
 * count (Stripe prorates). Best effort; the subscription.updated webhook
 * writes the confirmed seat count back.
 */
export async function syncSeats(workspaceId: string): Promise<void> {
  const s = stripe();
  if (!s) return;
  const [w] = await serviceDb()<{ plan: PlanId; stripe_subscription_id: string | null; n: number }[]>`
    select plan, stripe_subscription_id,
      (select count(*)::int from workspace_members where workspace_id = ${workspaceId}) as n
    from workspaces where id = ${workspaceId}`;
  if (!w || w.plan !== "team" || !w.stripe_subscription_id) return;
  try {
    const sub = await s.subscriptions.retrieve(w.stripe_subscription_id);
    const item = sub.items.data[0];
    if (item && item.quantity !== w.n) {
      await s.subscriptionItems.update(item.id, { quantity: Math.max(1, w.n), proration_behavior: "create_prorations" });
    }
  } catch (err) {
    console.error("[billing] seat sync failed", workspaceId, err instanceof Error ? err.message : err);
  }
}

/**
 * Daily job: plan credits Stripe doesn't invoice for. Idempotent (keyed on
 * ledger rows) and serialised with an advisory lock.
 *  - Free: top up to the plan's 10 once per calendar month (credits don't
 *    stack; the signup grant counts as that month's).
 *  - Founding brands in their free period: their plan's credits (Pro if they
 *    haven't picked one) every 30 days. A Stripe trial covers the whole free
 *    period with one $0 invoice, so these grants are what keep months 2–6 fed.
 */
export async function grantMonthlyCredits(now = new Date()): Promise<{ free: number; founding: number }> {
  const month = now.toISOString().slice(0, 7);
  const monthStart = new Date(`${month}-01T00:00:00Z`);
  const since30 = new Date(now.getTime() - 30 * 86400_000);
  return serviceDb().begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('atelier:monthly-credits'))`;
    let free = 0;
    let founding = 0;
    const freeRows = await tx<{ id: string; credits_balance: number }[]>`
      select w.id, w.credits_balance from workspaces w
      where w.plan = 'free' and not (w.founding_member and coalesce(w.founding_expires_at > ${now}, false))
        and not exists (select 1 from credit_ledger l where l.workspace_id = w.id
          and (l.reason = ${`grant:monthly:free:${month}`} or (l.reason = 'signup_free_credits' and l.created_at >= ${monthStart})))
      for update of w`;
    const cap = PLANS.free.monthlyCredits;
    for (const w of freeRows) {
      // Zero-delta rows are kept as the month's marker and hidden in the UI.
      await adjustCredits(w.id, Math.max(0, cap - w.credits_balance), `grant:monthly:free:${month}`, { tx });
      free++;
    }
    const foundingRows = await tx<{ id: string; plan: PlanId; seats: number }[]>`
      select w.id, w.plan, w.seats from workspaces w
      where w.founding_member and w.founding_expires_at > ${now}
        and not exists (select 1 from credit_ledger l where l.workspace_id = w.id
          and l.reason like 'grant:monthly:%' and l.reason not like 'grant:monthly:free%' and l.created_at > ${since30})
      for update of w`;
    for (const w of foundingRows) {
      const plan: PlanId = w.plan === "free" ? "pro" : w.plan;
      await adjustCredits(w.id, monthlyCreditsFor(plan, w.seats), `grant:monthly:${plan}`, { tx });
      founding++;
    }
    return { free, founding };
  });
}
