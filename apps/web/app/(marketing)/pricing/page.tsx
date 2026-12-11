import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import Link from "next/link";
import { PLANS, CREDIT_TOPUPS, FOUNDING } from "@atelier/shared";

export const metadata = { title: "Pricing" };

export default function Pricing() {
  return (
    <main className="mx-auto max-w-6xl px-6 py-16">
      <h1 className="font-serif text-5xl">Pricing</h1>
      <p className="mt-2 text-muted-foreground">1 credit = 1 standard image. Drafts cost half. Upscales cost 2.</p>
      <div className="mt-10 grid gap-4 md:grid-cols-4">
        {Object.values(PLANS).map((p) => (
          <div key={p.id} className="flex flex-col rounded-lg border border-border bg-white p-6 shadow-soft">
            <h2 className="font-serif text-[26px] leading-tight">{p.name}</h2>
            <p className="mt-2 text-3xl font-semibold">
              ${p.priceMonthlyUsd}
              <span className="text-sm font-normal text-muted-foreground">{p.perSeat ? " /seat/mo" : " /mo"}</span>
            </p>
            <p className="mt-1 text-sm text-accent">{p.monthlyCredits} credits{p.perSeat ? " per seat" : ""} / month</p>
            <ul className="mt-4 flex-1 space-y-1 text-sm text-muted-foreground">
              {p.features.map((f) => <li key={f}>• {f}</li>)}
            </ul>
            <Link href="/login" className={cn(buttonVariants(), "mt-6")}>
              {p.id === "free" ? "Start free" : `Choose ${p.name}`}
            </Link>
          </div>
        ))}
      </div>
      <div className="mt-10 grid gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-border bg-white p-6">
          <h3 className="font-serif text-[22px] leading-tight">Credit top-ups</h3>
          <ul className="mt-2 text-sm text-muted-foreground">
            {CREDIT_TOPUPS.map((t) => <li key={t.id}>{t.credits} credits — ${t.priceUsd}</li>)}
          </ul>
        </div>
        <div className="rounded-lg border border-border bg-white p-6">
          <h3 className="font-serif text-[22px] leading-tight">Founding brands</h3>
          <p className="mt-2 text-sm text-muted-foreground">
            Our first {FOUNDING.maxBrands} brands get {FOUNDING.freeMonths} months free, then {FOUNDING.lifetimeDiscountPercent}% off for life, plus concierge onboarding.
          </p>
        </div>
      </div>
    </main>
  );
}
