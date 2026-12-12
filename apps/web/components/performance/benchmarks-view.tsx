"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, ErrorState, Label, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { INDUSTRIES, INDUSTRY_LABEL, type BenchmarkCell, type Industry } from "@/lib/performance/benchmarks";
import { fmtInt, fmtPct, fmtX } from "@/lib/performance/metrics";
import { PLATFORM_LABEL, type Platform } from "@/lib/performance/detect";
import { PerformanceNav } from "./nav";

interface Data {
  opted_in: boolean;
  industry: Industry | null;
  opted_in_at?: string;
  cells: BenchmarkCell[];
  own: { platform: string; impressions: number; ctr: number | null; cvr: number | null; roas: number | null }[];
  rules: { min_workspaces: number; min_impressions: number; days: number };
  can_change: boolean;
}

export function BenchmarksView() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const key = ["performance-benchmarks", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Data>(`/api/performance/benchmarks?workspace_id=${ws.id}`) });
  const [industry, setIndustry] = useState<Industry>("fashion");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const owner = ws.role === "owner";

  async function act(body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      const r = await apiFetch<Omit<Data, "can_change">>("/api/performance/benchmarks", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, ...body }) });
      qc.setQueryData<Data>(key, { ...r, can_change: owner });
      setConfirm(false);
      toast.info(done);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }

  const header = (
    <>
      <PageHeader title="Benchmarks" description="How your rates compare with other brands in your industry. Off unless the workspace owner turns it on, and only ever built from aggregated numbers." />
      <PerformanceNav />
    </>
  );
  if (q.isLoading) return <div className="p-8">{header}<Skeleton className="h-64" /></div>;
  if (q.error) return <div className="p-8">{header}<ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const d = q.data!;
  const shared = (
    <dl className="mt-3 grid gap-4 text-sm leading-relaxed md:grid-cols-2">
      <div><dt className="font-medium">What is shared</dt><dd className="mt-1 text-muted-foreground">Three rates per ad platform for the last {d.rules.days} days: click-through rate, conversion rate and return on ad spend. They are combined with other brands&apos; rates into a median and a middle range.</dd></div>
      <div><dt className="font-medium">What is never shared</dt><dd className="mt-1 text-muted-foreground">Images, ad names, copy, audiences, spend or revenue amounts, your brand or workspace name. Nothing is used to train a model.</dd></div>
      <div><dt className="font-medium">When a benchmark shows</dt><dd className="mt-1 text-muted-foreground">Only when at least {d.rules.min_workspaces} participating brands in the same industry each have {fmtInt(d.rules.min_impressions)}+ impressions on that platform, so no single brand can be read out of it.</dd></div>
      <div><dt className="font-medium">Leaving</dt><dd className="mt-1 text-muted-foreground">Turn it off at any time. Your rates drop out of the next calculation; no copy is kept.</dd></div>
    </dl>
  );

  if (!d.opted_in) {
    return (
      <div className="p-8">
        {header}
        <Card className="max-w-4xl p-6" data-testid="benchmarks-off">
          <h2 className="font-serif text-[26px] leading-tight">Benchmarks are off for this workspace</h2>
          {shared}
          {owner ? (
            <div className="mt-6 grid gap-3 border-t border-border pt-5">
              <div className="flex items-center gap-3"><Label htmlFor="bm-industry">Industry</Label>
                <Select id="bm-industry" value={industry} onChange={(e) => setIndustry(e.target.value as Industry)} data-testid="benchmark-industry">{INDUSTRIES.map((i) => <option key={i} value={i}>{INDUSTRY_LABEL[i]}</option>)}</Select></div>
              <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} data-testid="benchmark-confirm" /> Include this workspace&apos;s aggregated rates in industry benchmarks, as described above.</label>
              <div><Button onClick={() => act({ action: "opt_in", industry, confirm: true }, "Benchmarks are on")} loading={busy} disabled={!confirm} data-testid="benchmark-opt-in">Turn on benchmarks</Button></div>
            </div>
          ) : (
            <p className="mt-5 border-t border-border pt-4 text-sm text-muted-foreground">Only the workspace owner can turn benchmarks on.</p>
          )}
        </Card>
      </div>
    );
  }
  const own = new Map(d.own.map((o) => [o.platform, o]));
  const band = (b: BenchmarkCell["ctr"], f: (v: number) => string) => (b ? <>{f(b.median)}<span className="block text-xs text-muted-foreground">middle half {f(b.p25)} to {f(b.p75)}</span></> : <span className="text-muted-foreground">n/a</span>);
  return (
    <div className="p-8">
      {header}
      <div className="grid max-w-5xl gap-6">
        <Card className="p-6" data-testid="benchmarks-on">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-serif text-[26px] leading-tight">{INDUSTRY_LABEL[d.industry!]}</h2>
            <span className="text-sm text-muted-foreground">On since {d.opted_in_at ? formatDate(d.opted_in_at) : "today"}</span>
            {owner && <Button size="sm" variant="outline" className="ml-auto" loading={busy} onClick={() => act({ action: "opt_out" }, "Benchmarks are off. Your rates are no longer included.")} data-testid="benchmark-opt-out">Turn off and stop sharing</Button>}
          </div>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm tabular-nums" data-testid="benchmark-table">
              <thead className="border-b border-border"><tr>{["Platform", "Brands", "CTR median", "Yours", "Conv. rate median", "Yours", "ROAS median", "Yours"].map((h, i) => <th key={i} scope="col" className="eyebrow px-2 py-2 text-left font-normal text-muted-foreground">{h}</th>)}</tr></thead>
              <tbody>
                {d.cells.map((c) => {
                  const o = own.get(c.platform);
                  return (
                    <tr key={c.platform} className="border-b border-border last:border-0 align-top" data-testid="benchmark-row" data-shown={c.shown}>
                      <td className="px-2 py-3">{PLATFORM_LABEL[c.platform as Platform]}</td>
                      {c.shown ? (
                        <>
                          <td className="px-2 py-3">{c.workspaces}</td>
                          <td className="px-2 py-3">{band(c.ctr, (v) => fmtPct(v))}</td><td className="px-2 py-3">{fmtPct(o?.ctr)}</td>
                          <td className="px-2 py-3">{band(c.cvr, (v) => fmtPct(v))}</td><td className="px-2 py-3">{fmtPct(o?.cvr)}</td>
                          <td className="px-2 py-3">{band(c.roas, (v) => fmtX(v))}</td><td className="px-2 py-3">{fmtX(o?.roas)}</td>
                        </>
                      ) : (
                        <td className="px-2 py-3 text-muted-foreground" colSpan={7} data-testid="benchmark-insufficient">Not enough participating brands yet. A benchmark appears once {d.rules.min_workspaces} brands in this industry have enough data on this platform.</td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
        <Card className="p-6"><h2 className="font-serif text-[22px] leading-tight">How this works</h2>{shared}</Card>
      </div>
    </div>
  );
}
