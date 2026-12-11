"use client";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CreditCard, Sparkles } from "lucide-react";
import { PLANS, CREDIT_TOPUPS, FOUNDING, type PlanId, type TopupId } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn, formatDate } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

interface Billing {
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
  ledger: { id: string; delta: number; balance_after: number; reason: string; created_at: string }[];
  usage_30d: { generated: number; spent: number };
  config: { configured: boolean; webhook: boolean; plans: Record<Exclude<PlanId, "free">, boolean>; topups: Record<TopupId, boolean>; founding_coupon: boolean };
}

/** Human labels for ledger reasons. */
export function reasonLabel(reason: string): string {
  const [head, a, b] = reason.split(":");
  switch (head) {
    case "signup_free_credits": return "Welcome credits";
    case "reserve": return `Generation (${(a ?? "").replace("_", " ")})`;
    case "refund": return a === "partial" ? "Refund — some images failed" : "Refund — generation failed";
    case "topup": return `Top-up (${CREDIT_TOPUPS.find((t) => t.id === a)?.credits ?? "?"} credits)`;
    case "grant":
      if (a === "monthly") return `${PLANS[b as PlanId]?.name ?? "Plan"} monthly credits`;
      if (a === "starter_pack") return "Starter pack";
      return "Credit grant";
    case "export": return "Export (AI expand)";
    default: return reason;
  }
}

export function BillingTab() {
  const ws = useWorkspace();
  const sp = useSearchParams();
  const checkout = sp.get("checkout");
  const [pollUntil, setPollUntil] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["billing", ws.id],
    queryFn: () => apiFetch<Billing>(`/api/billing?workspace_id=${ws.id}`),
    refetchInterval: () => (Date.now() < pollUntil ? 2000 : false),
  });
  const announced = useRef(false);
  useEffect(() => {
    if (announced.current || !checkout) return;
    announced.current = true;
    if (checkout === "success") {
      toast.success("Payment received. Credits appear as soon as Stripe confirms.");
      setPollUntil(Date.now() + 20_000);
    } else if (checkout === "cancelled") toast.info("Checkout cancelled. Nothing was charged.");
  }, [checkout]);

  if (q.isLoading) return <Skeleton className="h-96" />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const b = q.data;
  const owner = ws.role === "owner";
  const plan = PLANS[b.plan];

  async function go(path: string, body: Record<string, unknown>, tag: string) {
    setBusy(tag);
    try {
      const r = await apiFetch<{ url: string }>(path, { method: "POST", body: JSON.stringify({ workspace_id: ws.id, ...body }) });
      window.location.href = r.url;
    } catch (e) {
      toast.error(e);
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-6" data-testid="billing-tab">
      {!b.config.configured && (
        <div className="flex gap-3 rounded-md border border-warning/40 bg-warning/10 p-4 text-sm" data-testid="billing-not-configured">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-medium">Payments aren&apos;t set up on this server.</p>
            <p className="text-muted-foreground">
              Plans and top-ups open Stripe Checkout once <code>STRIPE_SECRET_KEY</code>, the <code>STRIPE_PRICE_*</code> ids and{" "}
              <code>STRIPE_WEBHOOK_SECRET</code> are set (see .env.example). Credits and the ledger below work without it.
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <Card className="p-6" data-testid="current-plan">
          <p className="text-sm text-muted-foreground">Plan</p>
          <p className="mt-1 font-serif text-[30px] leading-tight">{plan.name}{plan.perSeat ? ` · ${b.seats} seat${b.seats === 1 ? "" : "s"}` : ""}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {b.monthly_credits} credits / month{b.plan_renews_at ? ` · renews ${formatDate(b.plan_renews_at)}` : ""}
          </p>
          {owner && b.has_billing_account && (
            <Button variant="outline" size="sm" className="mt-4" loading={busy === "portal"} onClick={() => go("/api/billing/portal", {}, "portal")} data-testid="manage-billing">
              <CreditCard /> Manage billing
            </Button>
          )}
        </Card>
        <Card className="p-6">
          <p className="text-sm text-muted-foreground">Credits</p>
          <p className="mt-1 font-serif text-[30px] leading-tight" data-testid="credit-balance">{b.credits}</p>
          <p className="mt-1 text-sm text-muted-foreground">1 credit = 1 image. Drafts cost half, upscales 2.</p>
        </Card>
        <Card className="p-6">
          <p className="text-sm text-muted-foreground">Last 30 days</p>
          <p className="mt-1 font-serif text-[30px] leading-tight">{b.usage_30d.generated} images</p>
          <p className="mt-1 text-sm text-muted-foreground">{b.usage_30d.spent} credits spent</p>
        </Card>
      </div>

      {b.founding_member && (
        <Card className="flex gap-3 border-accent/40 bg-accent/5 p-5" data-testid="founding-banner">
          <Sparkles className="mt-0.5 size-5 shrink-0 text-accent" />
          <div className="text-sm">
            <p className="font-medium">Founding brand</p>
            <p className="text-muted-foreground">
              {b.founding_active && b.founding_expires_at
                ? `Free until ${formatDate(b.founding_expires_at)}, then ${FOUNDING.lifetimeDiscountPercent}% off for life. Pro limits apply while you're free; pick a plan any time and you won't be charged before then.`
                : `${FOUNDING.lifetimeDiscountPercent}% off any plan, for life.`}
            </p>
          </div>
        </Card>
      )}

      <div>
        <h2 className="mb-3 font-serif text-[26px] leading-tight">Plans</h2>
        <div className="grid gap-4 md:grid-cols-4" data-testid="plan-cards">
          {Object.values(PLANS).map((p) => {
            const current = p.id === b.plan;
            const available = p.id !== "free" && b.config.plans[p.id as Exclude<PlanId, "free">];
            return (
              <Card key={p.id} className={cn("flex flex-col p-5", current && "ring-2 ring-primary")}>
                <div className="flex items-center justify-between">
                  <h3 className="font-serif text-[22px] leading-tight">{p.name}</h3>
                  {current && <Badge tone="accent">Current</Badge>}
                </div>
                <p className="mt-1 text-2xl font-semibold">
                  ${b.founding_member && p.priceMonthlyUsd ? (p.priceMonthlyUsd * (100 - FOUNDING.lifetimeDiscountPercent)) / 100 : p.priceMonthlyUsd}
                  <span className="text-sm font-normal text-muted-foreground">{p.perSeat ? "/seat/mo" : "/mo"}</span>
                </p>
                <ul className="mt-3 flex-1 space-y-1 text-xs text-muted-foreground">
                  {p.features.map((f) => <li key={f}>• {f}</li>)}
                </ul>
                {owner && p.id !== "free" && !current && (
                  <Button className="mt-4" size="sm" disabled={!available} loading={busy === p.id} data-testid={`choose-${p.id}`}
                    title={available ? undefined : "Stripe price not configured"}
                    onClick={() => go("/api/billing/checkout", { item: { kind: "plan", plan: p.id } }, p.id)}>
                    {b.has_subscription ? "Switch plan" : `Choose ${p.name}`}
                  </Button>
                )}
              </Card>
            );
          })}
        </div>
        {!owner && <p className="mt-2 text-xs text-muted-foreground">Only the workspace owner can change the plan.</p>}
      </div>

      <Card className="flex flex-wrap items-center gap-3 p-5">
        <div className="flex-1">
          <h2 className="font-serif text-[22px] leading-tight">Top up credits</h2>
          <p className="text-sm text-muted-foreground">One-off packs. They never expire.</p>
        </div>
        {CREDIT_TOPUPS.map((t) => (
          <Button key={t.id} variant="outline" disabled={!owner || !b.config.topups[t.id]} loading={busy === t.id} data-testid={`topup-${t.id}`}
            onClick={() => go("/api/billing/checkout", { item: { kind: "topup", topup: t.id } }, t.id)}>
            {t.credits} credits — ${t.priceUsd}
          </Button>
        ))}
      </Card>

      <Card className="p-0">
        <h2 className="px-6 pt-5 font-serif text-[26px] leading-tight">Credit history</h2>
        {b.ledger.length === 0 ? (
          <div className="p-6"><EmptyState title="No credit activity yet" /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="mt-3 w-full text-sm" data-testid="ledger">
              <thead className="text-left text-xs text-muted-foreground">
                <tr><th className="px-6 py-2 font-normal">Date</th><th className="py-2 font-normal">Activity</th><th className="py-2 text-right font-normal">Change</th><th className="px-6 py-2 text-right font-normal">Balance</th></tr>
              </thead>
              <tbody className="divide-y">
                {b.ledger.map((l) => (
                  <tr key={l.id}>
                    <td className="px-6 py-2 text-muted-foreground">{formatDate(l.created_at)}</td>
                    <td className="py-2">{reasonLabel(l.reason)}</td>
                    <td className={cn("py-2 text-right tabular-nums", l.delta > 0 ? "text-success" : "text-foreground")}>{l.delta > 0 ? `+${l.delta}` : l.delta}</td>
                    <td className="px-6 py-2 text-right tabular-nums">{l.balance_after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
