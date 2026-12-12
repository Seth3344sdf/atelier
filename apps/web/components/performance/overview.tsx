"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ImageOff, Link2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Input, Label, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { fmtInt, fmtMoney, fmtPct, fmtX } from "@/lib/performance/metrics";
import { AB_LABEL } from "@/lib/performance/variations";
import { PLATFORM_LABEL, type Platform } from "@/lib/performance/detect";
import { AssetPicker } from "./asset-picker";
import { PerformanceNav, Stat } from "./nav";
import type { CreativeView, Overview } from "./types";

type SortKey = "spend" | "ctr" | "cac" | "roas" | "name";
const FATIGUE_TONE = { fatigued: "danger", watch: "warning", healthy: "success", not_enough_data: "default" } as const;
const FATIGUE_LABEL = { fatigued: "Fatigued", watch: "Watch", healthy: "Healthy", not_enough_data: "Not enough data" } as const;

function sortValue(c: CreativeView, k: SortKey): number | string | null {
  if (k === "name") return c.name.toLowerCase();
  if (k === "spend") return c.totals.spend;
  if (k === "ctr") return c.ctr;
  if (k === "cac") return c.cac.value;
  return c.roas.value;
}

export function Signal({ label, score, missing, testId }: { label: string; score: number | null; missing: string | null; testId?: string }) {
  return (
    <div className="min-w-[84px]" data-testid={testId}>
      <p className="eyebrow text-muted-foreground">{label}</p>
      {score === null ? (
        <p className="mt-1 text-xs text-muted-foreground">{missing ?? "Not available"}</p>
      ) : (
        <>
          <p className="mt-0.5 text-sm tabular-nums">{Math.round(score * 100)}%</p>
          <div className="mt-1 h-0.5 w-16 bg-muted" aria-hidden><div className="h-full bg-ink" style={{ width: `${Math.round(score * 100)}%` }} /></div>
        </>
      )}
    </div>
  );
}

export function SignalsExplainer() {
  return (
    <Card className="p-5" data-testid="signals-explainer">
      <h2 className="font-serif text-[22px] leading-tight">Three signals, kept apart</h2>
      <dl className="mt-3 grid gap-4 text-sm leading-relaxed md:grid-cols-3">
        <div><dt className="font-medium">Taste match</dt><dd className="mt-1 text-muted-foreground">How close the image is to a learned taste profile: your own personal one if you keep one, otherwise the workspace&apos;s. It describes what you like.</dd></div>
        <div><dt className="font-medium">Brand match</dt><dd className="mt-1 text-muted-foreground">How close the image&apos;s colours are to the brand kit. It describes whether it looks like the brand.</dd></div>
        <div><dt className="font-medium">Performance</dt><dd className="mt-1 text-muted-foreground">What the ad did when people saw it, with how many impressions that rests on. It describes what worked commercially.</dd></div>
      </dl>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">They often disagree: an image you love can underperform, and a strong ad can be off-brand. Atelier never blends them into one score, so you can see which one you are trading against which.</p>
    </Card>
  );
}

export function PerformanceOverview() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [audience, setAudience] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "spend", dir: -1 });
  const [unlinkedOnly, setUnlinkedOnly] = useState(false);
  const [linking, setLinking] = useState<CreativeView | null>(null);
  const qs = new URLSearchParams({ workspace_id: ws.id, ...(from ? { from } : {}), ...(to ? { to } : {}), ...(audience ? { audience } : {}) }).toString();
  const q = useQuery({ queryKey: ["performance", ws.id, from, to, audience], queryFn: () => apiFetch<Overview>(`/api/performance?${qs}`), placeholderData: (prev) => prev });
  const refresh = () => qc.invalidateQueries({ queryKey: ["performance", ws.id] });

  const rows = useMemo(() => {
    const list = (q.data?.creatives ?? []).filter((c) => !unlinkedOnly || !c.asset);
    return [...list].sort((a, b) => {
      const x = sortValue(a, sort.key);
      const y = sortValue(b, sort.key);
      if (x === null && y === null) return 0;
      if (x === null) return 1; // "not available" always sinks
      if (y === null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [q.data, sort, unlinkedOnly]);

  async function link(creativeId: string, assetId: string | null) {
    try {
      await apiFetch(`/api/performance/creatives/${creativeId}/link`, { method: "POST", body: JSON.stringify({ workspace_id: ws.id, asset_id: assetId }) });
      toast.success(assetId ? "Linked" : "Unlinked");
      setLinking(null);
      void refresh();
    } catch (e) {
      toast.error(e);
    }
  }
  async function rematch() {
    try {
      const r = await apiFetch<{ linked: number }>("/api/performance/link", { method: "POST", body: JSON.stringify({ workspace_id: ws.id }) });
      toast.info(r.linked ? `Linked ${r.linked} more ad${r.linked === 1 ? "" : "s"} by name or id` : "No new matches. Link the rest by hand.");
      void refresh();
    } catch (e) {
      toast.error(e);
    }
  }

  const header = (
    <>
      <PageHeader title="Performance" description="What your ads did, per creative, next to the image that ran. Every number shows the sample it rests on."
        actions={editor && <Button asChild variant="outline"><Link href={`/w/${ws.slug}/performance/import`} data-testid="go-import"><Upload /> Import results</Link></Button>} />
      <PerformanceNav />
    </>
  );
  if (q.isLoading) return <div className="p-8">{header}<Skeleton className="mb-4 h-28" /><div className="mb-4 grid grid-cols-4 gap-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div><Skeleton className="h-64" /></div>;
  if (q.error) return <div className="p-8">{header}<ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const d = q.data!;
  if (!d.has_data) {
    return (
      <div className="p-8">
        {header}
        <div data-testid="performance-empty">
          <EmptyState title="No ad results yet" description="Import a CSV export from Meta, TikTok, Google Ads or Shopify. No account connection or keys are needed, and nothing leaves this workspace."
            action={editor ? <Button asChild><Link href={`/w/${ws.slug}/performance/import`}>Import a CSV</Link></Button> : undefined} />
        </div>
      </div>
    );
  }
  const t = d.totals;
  const cur = d.currency;
  const e = d.experiment;
  const th = (key: SortKey, label: string, align = "text-right") => (
    <th scope="col" className={cn("px-3 py-2 font-normal", align)} aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button type="button" data-testid={`sort-${key}`} className="eyebrow inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
        onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === "name" || key === "cac" ? 1 : -1 }))}>
        {label}{sort.key === key && (sort.dir === 1 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />)}
      </button>
    </th>
  );

  return (
    <div className="p-8">
      {header}

      {e && (
        <section aria-label="Next experiment" className="foil-edge mb-8 rounded-xl p-px" data-testid="next-experiment"><div className="rounded-[13px] bg-white p-6">
          <p className="eyebrow text-muted-foreground">Next experiment · {AB_LABEL[e.variable]}</p>
          <h2 className="mt-2 font-serif text-[28px] leading-tight" data-testid="experiment-hypothesis">{e.hypothesis}</h2>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">{e.evidence}</p>
          <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-4">
            <div><dt className="eyebrow text-muted-foreground">Variable</dt><dd className="mt-1">{AB_LABEL[e.variable]} only</dd></div>
            <div><dt className="eyebrow text-muted-foreground">Variants needed</dt><dd className="mt-1">{e.variants_needed} (the original and one change)</dd></div>
            <div><dt className="eyebrow text-muted-foreground">Sized to detect</dt><dd className="mt-1">{Math.round(e.detectable_lift * 100)}% relative difference in CTR</dd></div>
            <div><dt className="eyebrow text-muted-foreground">Budget needed</dt><dd className="mt-1 tabular-nums" data-testid="experiment-budget">{e.budget === null ? "Not enough data to size" : `about ${fmtMoney(e.budget, cur)}`}</dd></div>
          </dl>
          <p className="mt-3 max-w-3xl text-xs leading-relaxed text-muted-foreground">{e.budget_note}</p>
          {editor && <Button asChild variant="outline" size="sm" className="mt-4"><Link href={`/w/${ws.slug}/performance/tests?variable=${e.variable}`} data-testid="setup-test">Set up this test</Link></Button>}
        </div></section>
      )}

      <div className="mb-4 flex flex-wrap items-end gap-3" data-testid="performance-filters">
        <div><Label htmlFor="pf-from" className="eyebrow mb-1 block font-normal text-muted-foreground">From</Label><Input id="pf-from" type="date" className="w-40" value={from} min={d.bounds.first_day ?? undefined} max={to || d.bounds.last_day || undefined} onChange={(ev) => setFrom(ev.target.value)} data-testid="range-from" /></div>
        <div><Label htmlFor="pf-to" className="eyebrow mb-1 block font-normal text-muted-foreground">To</Label><Input id="pf-to" type="date" className="w-40" value={to} min={from || d.bounds.first_day || undefined} max={d.bounds.last_day ?? undefined} onChange={(ev) => setTo(ev.target.value)} data-testid="range-to" /></div>
        {d.audiences.length > 0 && (
          <div><Label htmlFor="pf-aud" className="eyebrow mb-1 block font-normal text-muted-foreground">Audience</Label>
            <Select id="pf-aud" value={audience} onChange={(ev) => setAudience(ev.target.value)} data-testid="audience-filter"><option value="">All audiences</option>{d.audiences.map((a) => <option key={a} value={a}>{a}</option>)}</Select></div>
        )}
        {(from || to || audience) && <Button variant="ghost" size="sm" onClick={() => { setFrom(""); setTo(""); setAudience(""); }}>Clear</Button>}
        <p className="ml-auto text-xs text-muted-foreground">Data from {d.bounds.first_day} to {d.bounds.last_day}{q.isFetching ? " · updating" : ""}</p>
      </div>

      <div className="mb-8 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Spend" value={fmtMoney(t.spend, cur)} note={`${fmtInt(t.impressions)} impressions · ${fmtInt(t.clicks)} clicks · CTR ${fmtPct(t.ctr)}`} testId="stat-spend" />
        <Stat label="Return on ad spend" testId="stat-roas" value={t.roas.value === null ? "Not available" : fmtX(t.roas.value)}
          note={t.roas.missing === "no_revenue_reported" ? "No revenue was reported in these results. Import a file with a revenue column, or Shopify sales." : t.roas.missing === "no_spend" ? "Revenue is reported but there is no spend next to it." : `${fmtMoney(t.revenue, cur)} revenue / ${fmtMoney(t.spend_with_revenue, cur)} spend${t.roas.coverage < 0.995 ? ` (covers ${Math.round(t.roas.coverage * 100)}% of spend; the rest reported no revenue)` : ""}`} />
        <Stat label={t.cac.basis === "conversions" ? "Cost per conversion" : "Customer acquisition cost"} testId="stat-cac" value={t.cac.value === null ? "Not available" : fmtMoney(t.cac.value, cur)}
          note={t.cac.basis === "new_customers" ? `${fmtMoney(t.spend_with_new_customers, cur)} spend / ${fmtInt(t.cac.n)} new customers${t.spend > 0 && t.spend_with_new_customers / t.spend < 0.995 ? ` (covers ${Math.round((t.spend_with_new_customers / t.spend) * 100)}% of spend; the rest reported no new customers)` : ""}` : t.cac.basis === "conversions" ? `New customers are not reported, so this is spend / ${fmtInt(t.cac.n)} conversions (repeat buyers included).` : "No new customers or conversions reported."} />
        <Stat label="Creatives" value={String(d.creatives.length)} note={`${d.linked} linked to an image · ${d.unlinked} not linked`} testId="stat-creatives" />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="font-serif text-[22px] leading-tight">Creatives</h2>
        <label className="ml-auto flex items-center gap-2 text-sm"><input type="checkbox" checked={unlinkedOnly} onChange={(ev) => setUnlinkedOnly(ev.target.checked)} data-testid="unlinked-only" /> Not linked only ({d.unlinked})</label>
        {editor && d.unlinked > 0 && <Button variant="outline" size="sm" onClick={rematch} data-testid="rematch"><Link2 /> Match by name again</Button>}
      </div>
      <div className="overflow-x-auto rounded-lg border border-border bg-white">
        <table className="w-full min-w-[1080px] text-sm" data-testid="creatives-table">
          <thead className="border-b border-border">
            <tr>
              {th("name", "Creative", "text-left")}
              {th("spend", "Spend")}
              {th("cac", "CAC")}
              {th("roas", "ROAS")}
              <th scope="col" className="eyebrow px-3 py-2 text-left font-normal text-muted-foreground">Fatigue</th>
              <th scope="col" className="eyebrow px-3 py-2 text-left font-normal text-muted-foreground">Taste</th>
              <th scope="col" className="eyebrow px-3 py-2 text-left font-normal text-muted-foreground">Brand</th>
              {th("ctr", "Performance", "text-left")}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={8} className="px-3 py-10 text-center text-muted-foreground">{unlinkedOnly ? "Every creative is linked to an image." : "No creatives in this range."}</td></tr>}
            {rows.map((c) => (
              <tr key={c.id} className="border-b border-border last:border-0 align-top" data-testid="creative-row" data-linked={c.asset ? "true" : "false"}>
                <td className="px-3 py-3">
                  <div className="flex items-start gap-3">
                    {c.asset ? (
                      <img src={c.asset.thumb_url} alt="" className="size-12 shrink-0 rounded-md border border-border object-cover" />
                    ) : (
                      <span className="flex size-12 shrink-0 items-center justify-center rounded-md border border-dashed border-border text-muted-foreground" title="Not linked to an image"><ImageOff className="size-4" /></span>
                    )}
                    <div className="min-w-0">
                      <Link href={`/w/${ws.slug}/performance/creatives/${c.id}`} className="font-medium underline-offset-4 hover:underline" data-testid="creative-link">{c.name}</Link>
                      <p className="mt-0.5 text-xs text-muted-foreground">{PLATFORM_LABEL[c.platform as Platform] ?? c.platform}{c.campaign_name ? ` · ${c.campaign_name}` : ""}</p>
                      {c.asset ? (
                        <p className="mt-0.5 text-xs text-muted-foreground" data-testid="link-source">{c.link_source === "manual" ? "Linked by hand" : c.link_source === "auto_id" ? "Matched by Atelier id" : c.link_source === "auto_file" ? "Matched by file name" : "Matched by ad name"}</p>
                      ) : editor ? (
                        <button type="button" className="mt-0.5 text-xs underline underline-offset-4" onClick={() => setLinking(c)} data-testid="link-image">Link an image</button>
                      ) : null}
                    </div>
                  </div>
                </td>
                <td className="px-3 py-3 text-right tabular-nums">{fmtMoney(c.totals.spend, cur)}</td>
                <td className="px-3 py-3 text-right tabular-nums" data-testid="cell-cac">
                  {c.cac.value === null ? <span className="text-muted-foreground">n/a</span> : fmtMoney(c.cac.value, cur)}
                  <p className="text-xs text-muted-foreground">{c.cac.basis === "new_customers" ? `${fmtInt(c.cac.n)} new customers` : c.cac.basis === "conversions" ? `per conversion · ${fmtInt(c.cac.n)}` : "no conversions"}</p>
                </td>
                <td className="px-3 py-3 text-right tabular-nums" data-testid="cell-roas">
                  {c.roas.value === null ? <span className="text-muted-foreground">n/a</span> : fmtX(c.roas.value)}
                  <p className="text-xs text-muted-foreground">{c.roas.missing === "no_revenue_reported" ? "no revenue reported" : c.roas.missing === "no_spend" ? "no spend" : `${fmtMoney(c.totals.revenue, cur)} revenue`}</p>
                </td>
                <td className="px-3 py-3"><Badge tone={FATIGUE_TONE[c.fatigue.status]} title={c.fatigue.reason} data-testid="fatigue-badge">{FATIGUE_LABEL[c.fatigue.status]}</Badge>{c.fatigue.change !== null && c.fatigue.status !== "not_enough_data" && <p className="mt-1 text-xs tabular-nums text-muted-foreground">CTR {c.fatigue.change >= 0 ? "+" : ""}{Math.round(c.fatigue.change * 100)}% vs first week</p>}</td>
                {c.signals ? (
                  <>
                    <td className="px-3 py-3"><Signal label={c.signals.taste.basis === "personal" ? "Your taste" : "Taste"} score={c.signals.taste.score} missing={c.signals.taste.missing} testId="signal-taste" /></td>
                    <td className="px-3 py-3"><Signal label="Brand" score={c.signals.brand.score} missing={c.signals.brand.missing} testId="signal-brand" /></td>
                  </>
                ) : (
                  <td className="px-3 py-3 text-xs text-muted-foreground" colSpan={2}>Link an image to see taste and brand match.</td>
                )}
                <td className="px-3 py-3" data-testid="signal-performance">
                  <p className="eyebrow text-muted-foreground">CTR</p>
                  <p className="mt-0.5 tabular-nums">{fmtPct(c.ctr)}{c.top_performer && <span className="ml-2 text-xs text-accent">top performer</span>}</p>
                  <p className="text-xs tabular-nums text-muted-foreground">{fmtInt(c.totals.impressions)} impressions · {fmtInt(c.totals.clicks)} clicks</p>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{d.fatigue_rule}</p>

      <div className="mt-8"><SignalsExplainer /></div>

      <AssetPicker open={linking !== null} onOpenChange={(o) => !o && setLinking(null)} title="Link an image" description={linking ? `Which library image ran as "${linking.name}"?` : undefined}
        onPick={(assetId) => (linking ? link(linking.id, assetId) : undefined)} />
    </div>
  );
}
