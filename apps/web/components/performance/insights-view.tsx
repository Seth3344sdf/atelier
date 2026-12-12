"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { fmtInt, fmtPct, fmtX } from "@/lib/performance/metrics";
import { ATTRIBUTE_RULES, type AttributeNarrative, type AttributeRow, type RateTest } from "@/lib/performance/attributes";
import type { Prediction, Readiness } from "@/lib/performance/predict";
import { AssetPicker } from "./asset-picker";
import { EstimateCard } from "./creative-view";
import { PerformanceNav, SourceBadge } from "./nav";
import { SignalsExplainer } from "./overview";

interface Data {
  linked: number;
  total_creatives: number;
  rows: AttributeRow[];
  narrative: AttributeNarrative & { source: "claude" | "local"; created_at: string | null };
  narrative_is_cached: boolean;
}
interface Estimate { readiness: Readiness; prediction: Prediction | null; reason: string | null }

function Gap({ t }: { t: RateTest }) {
  if (t.lift === null) return <span className="text-muted-foreground">n/a</span>;
  return (
    <span title={t.note}>
      <span className="tabular-nums">{t.lift >= 0 ? "+" : ""}{Math.round(t.lift * 100)}%</span>{" "}
      {t.clears ? <Badge tone="success">Clears the bar</Badge> : <span className="text-xs text-muted-foreground">not conclusive</span>}
    </span>
  );
}

export function InsightsView() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const key = ["performance-attributes", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Data>(`/api/performance/attributes?workspace_id=${ws.id}`) });
  const [writing, setWriting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const baseline = useQuery({ queryKey: ["performance", ws.id, "", "", ""], queryFn: () => apiFetch<{ readiness: Readiness }>(`/api/performance?workspace_id=${ws.id}`) });

  async function write() {
    setWriting(true);
    try {
      const n = await apiFetch<AttributeNarrative & { source: "claude" | "local" }>("/api/performance/attributes", { method: "POST", body: JSON.stringify({ workspace_id: ws.id }) });
      qc.setQueryData<Data>(key, (d) => (d ? { ...d, narrative: { ...n, created_at: new Date().toISOString() }, narrative_is_cached: true } : d));
    } catch (e) {
      toast.error(e);
    } finally {
      setWriting(false);
    }
  }
  async function estimateFor(assetId: string) {
    try {
      setEstimate(await apiFetch<Estimate>(`/api/performance/estimate?workspace_id=${ws.id}&asset_id=${assetId}`));
      setPicking(false);
    } catch (e) {
      toast.error(e);
    }
  }

  const header = (
    <>
      <PageHeader title="Insights" description="Which visual characteristics went with better results in your own past ads. Correlation, with the number of creatives behind every line." />
      <PerformanceNav />
    </>
  );
  if (q.isLoading) return <div className="p-8">{header}<Skeleton className="mb-4 h-32" /><Skeleton className="h-64" /></div>;
  if (q.error) return <div className="p-8">{header}<ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const d = q.data!;
  if (d.total_creatives === 0) {
    return <div className="p-8">{header}<div data-testid="insights-empty"><EmptyState title="Nothing to compare yet" description="Import ad results and link them to library images. Insights compare the look of each image with what the ad did." action={<Button asChild><Link href={`/w/${ws.slug}/performance/import`}>Import results</Link></Button>} /></div></div>;
  }
  const usable = d.rows.filter((r) => r.enough);
  const thin = d.rows.filter((r) => !r.enough);
  const readiness = estimate?.readiness ?? baseline.data?.readiness;

  return (
    <div className="p-8">
      {header}
      <div className="grid gap-6">
        <Card className="p-6" data-testid="narrative">
          <div className="flex flex-wrap items-center gap-3">
            <p className="eyebrow text-muted-foreground">Readout · {d.linked} linked creatives of {d.total_creatives}</p>
            <SourceBadge source={d.narrative.source} />
            {editor && usable.length > 0 && <Button size="sm" variant="outline" className="ml-auto" onClick={write} loading={writing} data-testid="write-narrative">{d.narrative_is_cached ? "Write again" : "Write the readout"}</Button>}
          </div>
          <h2 className="mt-3 font-serif text-[26px] leading-tight" data-testid="narrative-headline">{d.narrative.headline}</h2>
          <ul className="mt-3 grid max-w-3xl gap-2 text-sm leading-relaxed">{d.narrative.findings.map((f, i) => <li key={i} data-testid="narrative-finding">{f}</li>)}</ul>
          <p className="mt-4 max-w-3xl border-t border-border pt-3 text-sm leading-relaxed text-muted-foreground" data-testid="correlation-caveat">{d.narrative.caveat}</p>
        </Card>

        <section aria-label="Visual characteristics">
          <h2 className="mb-3 font-serif text-[22px] leading-tight">Visual characteristics</h2>
          {d.rows.length === 0 ? (
            <p className="rounded-lg border border-border bg-white p-6 text-sm leading-relaxed text-muted-foreground" data-testid="attributes-empty">
              {d.linked === 0 ? "None of your ads are linked to a library image yet. Link them on the overview; the comparison uses each image's palette, light, composition, subjects, tags and text." : `Only ${d.linked} linked creative${d.linked === 1 ? "" : "s"} with results, and they do not differ on any characteristic yet. Link more ads to their images.`}
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border bg-white">
              <table className="w-full min-w-[980px] text-sm" data-testid="attribute-table">
                <thead className="border-b border-border">
                  <tr>{["Characteristic", "Creatives with / without", "CTR with / without", "CTR gap", "CVR with / without", "CVR gap", "ROAS with / without"].map((h) => <th key={h} scope="col" className="eyebrow px-3 py-2 text-left font-normal text-muted-foreground">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {[...usable, ...thin].map((r) => (
                    <tr key={r.key} className={cn("border-b border-border last:border-0 align-top", !r.enough && "text-muted-foreground")} data-testid="attribute-row" data-enough={r.enough}>
                      <td className="px-3 py-2.5">{r.label}{!r.enough && <p className="text-xs">Too few creatives to compare</p>}</td>
                      <td className="px-3 py-2.5 tabular-nums">{r.with.creatives} / {r.without.creatives}<p className="text-xs text-muted-foreground">{fmtInt(r.with.impressions)} / {fmtInt(r.without.impressions)} impr.</p></td>
                      <td className="px-3 py-2.5 tabular-nums">{fmtPct(r.with.ctr)} / {fmtPct(r.without.ctr)}</td>
                      <td className="px-3 py-2.5"><Gap t={r.ctr} /></td>
                      <td className="px-3 py-2.5 tabular-nums">{fmtPct(r.with.cvr)} / {fmtPct(r.without.cvr)}</td>
                      <td className="px-3 py-2.5"><Gap t={r.cvr} /></td>
                      <td className="px-3 py-2.5 tabular-nums">{fmtX(r.with.roas)} / {fmtX(r.without.roas)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-2 max-w-4xl text-xs leading-relaxed text-muted-foreground" data-testid="significance-rule">
            Rates are pooled across the creatives on each side. A gap clears the bar only with at least {ATTRIBUTE_RULES.minGroup} creatives on each side, {fmtInt(ATTRIBUTE_RULES.minImpressions)} impressions (CTR) or {ATTRIBUTE_RULES.minClicks} clicks (CVR) on each side, a two-proportion test at p &lt; {ATTRIBUTE_RULES.alpha}, and the same direction creative by creative (the leading side wins at least three of every four creative-to-creative pairs). ROAS is shown without a test. All of it is correlation.
          </p>
        </section>

        <section aria-label="Estimate">
          {readiness ? (
            <EstimateCard readiness={readiness} prediction={estimate?.prediction ?? null} reason={estimate ? estimate.reason : "Choose a library image to see the range for it."} subject="the image you chose" />
          ) : <Skeleton className="h-32" />}
          {readiness?.ready && <Button variant="outline" size="sm" className="mt-3" onClick={() => setPicking(true)} data-testid="estimate-pick">Choose an image to estimate</Button>}
        </section>

        <SignalsExplainer />
      </div>
      <AssetPicker open={picking} onOpenChange={setPicking} title="Estimate an image" description="The range comes from your past creatives that look most like it." onPick={estimateFor} />
    </div>
  );
}
