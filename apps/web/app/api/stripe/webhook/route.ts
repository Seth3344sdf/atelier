import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { route, HttpError } from "@/lib/http";
import { env } from "@/lib/env";
import { stripe, handleStripeEvent } from "@/lib/billing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Stripe webhook. The signature is verified against the raw body before
 * anything is read; handling is idempotent (stripe_events + ledger
 * stripe_event_id), so Stripe retries are safe.
 */
export const POST = route(async (req) => {
  const s = stripe();
  const secret = env().STRIPE_WEBHOOK_SECRET;
  if (!s || !secret) throw new HttpError(503, "billing_not_configured", "Stripe webhook is not configured");
  const sig = req.headers.get("stripe-signature");
  if (!sig) throw new HttpError(400, "bad_signature", "Missing Stripe-Signature header");
  const body = await req.text();
  let event: Stripe.Event;
  try {
    event = s.webhooks.constructEvent(body, sig, secret);
  } catch {
    throw new HttpError(400, "bad_signature", "Invalid Stripe signature");
  }
  const result = await handleStripeEvent(event);
  return NextResponse.json({ received: true, result });
});
