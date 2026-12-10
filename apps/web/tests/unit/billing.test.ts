import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type Stripe from "stripe";
import { NextRequest } from "next/server";
import { serviceDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { handleStripeEvent, planForPrice, isFoundingActive, resetStripeClient, stripe } from "@/lib/billing";
import { POST as webhook } from "@/app/api/stripe/webhook/route";

/**
 * Webhook handling against the test database (atelier_test). Events are
 * shaped like Stripe's; signature verification is covered by the Stripe SDK.
 */
const sql = () => serviceDb();
let wsId = "";
let userId = "";
const evt = (id: string, type: string, object: Record<string, unknown>) =>
  ({ id, type, object: "event", data: { object } }) as unknown as Stripe.Event;
const balance = async () => (await sql()<{ c: number }[]>`select credits_balance as c from workspaces where id = ${wsId}`)[0]!.c;

beforeAll(async () => {
  process.env.STRIPE_PRICE_PRO = "price_pro_test";
  process.env.STRIPE_PRICE_TEAM = "price_team_test";
  process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";
  resetEnvCache();
  resetStripeClient();
  const email = `billing-${Date.now()}@test.local`;
  const [u] = await sql()<{ id: string }[]>`insert into auth.users (email) values (${email}) returning id`;
  userId = u!.id;
  const [w] = await sql()<{ id: string }[]>`select id from workspaces where owner_id = ${userId}`;
  wsId = w!.id;
});

afterAll(async () => {
  await sql()`delete from workspaces where id = ${wsId}`;
  await sql()`delete from auth.users where id = ${userId}`;
});

describe("stripe webhook", () => {
  it("maps prices to plans", () => {
    expect(planForPrice("price_pro_test")).toBe("pro");
    expect(planForPrice("price_unknown")).toBeNull();
  });

  it("credits a top-up exactly once, even when Stripe retries", async () => {
    const before = await balance();
    const e = evt(`evt_topup_${wsId}`, "checkout.session.completed", {
      mode: "payment", payment_status: "paid", customer: "cus_test_1", client_reference_id: wsId,
      metadata: { workspace_id: wsId, topup_id: "topup_100", credits: "999999" },
    });
    expect(await handleStripeEvent(e)).toBe("processed");
    expect(await handleStripeEvent(e)).toBe("duplicate");
    expect(await balance()).toBe(before + 100); // credits come from config, never from metadata
  });

  it("ignores an unpaid top-up", async () => {
    const before = await balance();
    const e = evt(`evt_unpaid_${wsId}`, "checkout.session.completed", {
      mode: "payment", payment_status: "unpaid", customer: "cus_test_1", metadata: { workspace_id: wsId, topup_id: "topup_500" },
    });
    expect(await handleStripeEvent(e)).toBe("ignored");
    expect(await balance()).toBe(before);
  });

  it("activates a subscription and grants monthly credits per invoice", async () => {
    await handleStripeEvent(evt(`evt_cs_${wsId}`, "checkout.session.completed", {
      mode: "subscription", customer: "cus_test_1", subscription: "sub_test_1", metadata: { workspace_id: wsId, plan: "pro" },
    }));
    await handleStripeEvent(evt(`evt_sub_${wsId}`, "customer.subscription.created", {
      id: "sub_test_1", status: "trialing", customer: "cus_test_1", current_period_end: 1893456000,
      metadata: { workspace_id: wsId, plan: "pro" }, items: { data: [{ price: { id: "price_pro_test" }, quantity: 1 }] },
    }));
    const before = await balance();
    const inv = evt(`evt_inv_${wsId}`, "invoice.paid", {
      billing_reason: "subscription_create", customer: "cus_test_1", subscription_details: { metadata: { workspace_id: wsId } },
      lines: { data: [{ price: { id: "price_pro_test" }, quantity: 1, period: { end: 1893456000 } }] },
    });
    expect(await handleStripeEvent(inv)).toBe("processed");
    expect(await handleStripeEvent(inv)).toBe("duplicate");
    expect(await balance()).toBe(before + 400);
    const [w] = await sql()<{ plan: string; stripe_customer_id: string; stripe_subscription_id: string }[]>`
      select plan, stripe_customer_id, stripe_subscription_id from workspaces where id = ${wsId}`;
    expect(w).toMatchObject({ plan: "pro", stripe_customer_id: "cus_test_1", stripe_subscription_id: "sub_test_1" });
    const ledger = await sql()<{ reason: string; stripe_event_id: string }[]>`
      select reason, stripe_event_id from credit_ledger where workspace_id = ${wsId} and stripe_event_id is not null order by created_at`;
    expect(ledger.map((l) => l.reason)).toEqual(["topup:topup_100", "grant:monthly:pro"]);
  });

  it("ignores proration invoices", async () => {
    const e = evt(`evt_prorate_${wsId}`, "invoice.paid", {
      billing_reason: "subscription_update", customer: "cus_test_1", lines: { data: [] },
    });
    expect(await handleStripeEvent(e)).toBe("ignored");
  });

  it("downgrades to free when the subscription ends; credits stay", async () => {
    const before = await balance();
    await handleStripeEvent(evt(`evt_del_${wsId}`, "customer.subscription.deleted", {
      id: "sub_test_1", status: "canceled", customer: "cus_test_1", current_period_end: 1893456000,
      metadata: {}, items: { data: [{ price: { id: "price_pro_test" }, quantity: 1 }] },
    }));
    const [w] = await sql()<{ plan: string; stripe_subscription_id: string | null }[]>`select plan, stripe_subscription_id from workspaces where id = ${wsId}`;
    expect(w).toEqual({ plan: "free", stripe_subscription_id: null });
    expect(await balance()).toBe(before);
  });

  it("webhook route rejects bad signatures and accepts signed events", async () => {
    const payload = JSON.stringify({
      id: `evt_signed_${wsId}`, object: "event", type: "checkout.session.completed",
      data: { object: { mode: "payment", payment_status: "paid", customer: "cus_test_1", metadata: { workspace_id: wsId, topup_id: "topup_100" } } },
    });
    const call = (sig: string | null) =>
      webhook(new NextRequest("http://x/api/stripe/webhook", { method: "POST", body: payload, headers: sig ? { "stripe-signature": sig } : {} }), {});
    expect((await call(null)).status).toBe(400);
    expect((await call("t=1,v1=deadbeef")).status).toBe(400);
    const before = await balance();
    const header = stripe()!.webhooks.generateTestHeaderString({ payload, secret: "whsec_test_secret" });
    const ok = await call(header);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ received: true, result: "processed" });
    expect(await balance()).toBe(before + 100);
    expect(await (await call(header)).json()).toEqual({ received: true, result: "duplicate" });
  });

  it("founding status needs a future expiry", () => {
    const now = new Date("2027-01-01");
    expect(isFoundingActive({ founding_member: true, founding_expires_at: new Date("2027-06-01") }, now)).toBe(true);
    expect(isFoundingActive({ founding_member: true, founding_expires_at: new Date("2026-06-01") }, now)).toBe(false);
    expect(isFoundingActive({ founding_member: false, founding_expires_at: new Date("2027-06-01") }, now)).toBe(false);
  });
});

describe("monthly credits", () => {
  it("tops Free up to 10 once per month and skips the signup month", async () => {
    const { grantMonthlyCredits } = await import("@/lib/billing");
    await sql()`update workspaces set plan = 'free', founding_member = false, credits_balance = 3 where id = ${wsId}`;
    // Signup month: the welcome credits count as this month's grant.
    await grantMonthlyCredits(new Date());
    expect(await balance()).toBe(3);
    const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 2));
    await grantMonthlyCredits(next);
    expect(await balance()).toBe(10);
    await sql()`update workspaces set credits_balance = 4 where id = ${wsId}`;
    await grantMonthlyCredits(next);
    expect(await balance()).toBe(4); // once per month
  });

  it("feeds founding brands every 30 days during the free period", async () => {
    const { grantMonthlyCredits } = await import("@/lib/billing");
    const now = new Date();
    await sql()`update workspaces set founding_member = true, founding_expires_at = ${new Date(now.getTime() + 150 * 86400_000)},
      credits_balance = 0, plan = 'free' where id = ${wsId}`;
    await sql()`delete from credit_ledger where workspace_id = ${wsId} and reason like 'grant:monthly:%' and reason not like 'grant:monthly:free%'`;
    await grantMonthlyCredits(now);
    expect(await balance()).toBe(400); // Pro credits while free
    await grantMonthlyCredits(new Date(now.getTime() + 10 * 86400_000));
    expect(await balance()).toBe(400);
    // A $0 trial-start invoice in the same window doesn't grant twice.
    await handleStripeEvent(evt(`evt_trial_${wsId}`, "invoice.paid", {
      billing_reason: "subscription_create", amount_paid: 0, customer: "cus_test_1",
      subscription_details: { metadata: { workspace_id: wsId } },
      lines: { data: [{ price: { id: "price_pro_test" }, quantity: 1, period: { end: 1893456000 } }] },
    }));
    expect(await balance()).toBe(400);
  });
});
