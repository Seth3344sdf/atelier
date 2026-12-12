"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, ErrorState, PageHeader, Progress, Skeleton } from "@/components/ui/primitives";
import { Segmented } from "@/components/ui/choice";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { fmtInt, fmtMoney, fmtPct, fmtX } from "@/lib/performance/metrics";
import { AB_LABEL, AB_OPTIONS, AB_VARIABLES, type AbVariable, type VariationProposal } from "@/lib/performance/variations";
import { PLATFORM_LABEL, type Platform } from "@/lib/performance/detect";
import { atelierTag } from "@/lib/performance/match";
import type { Fatigue } from "@/lib/performance/fatigue";
import type { Prediction, Readiness } from "@/lib/performance/predict";
import type { Cac, Roas, Totals } from "@/lib/performance/metrics";
import type { Signals } from "@/lib/performance/repo";
import { AssetPicker } from "./asset-picker";
import { LineChart } from "./chart";
import { GenerationResult } from "./generation-result";
import { PerformanceNav, SourceBadge, Stat } from "./nav";
import { Signal } from "./overview";

interface Detail {
  creative: { id: string; name: string; platform: string; external_id: string; campaign_name: string | null; adset_name: string | null; file_name: string | null; link_source: string | null };
  asset: { id: string; thumb_url: string; url: string; title: string | null; license: string } | null;
  totals: Totals & { ctr: number | null; cvr: number | null; cac: Cac; roas: Roas };
  workspace_ctr: number | null;
  series: { day: string; impressions: number; clicks: number; frequency: number | null; spend?: number; conversions?: number }[];
  fatigue: Fatigue;
  fatigue_rule: string;
  signals: Signals | null;
  top_performer: boolean;
  readiness: Readiness;
  prediction: Prediction | null;
  by_audience: { audience: string; spend: number; impressions: number; clicks: number; conversions: number }[];
}
interface Proposals { eligible: boolean; linked: boolean; proposals: VariationProposal[]; source: "claude" | "local" | null; draft?: boolean }

const FATIGUE_TONE = { fatigued: "danger", watch: "warning", healthy: "success", not_enough_data: "default" } as const;
const FATIGUE_LABEL = { fatigued: "Fatigued", watch: "Watch", healthy: "Healthy", not_enough_data: "Not enough data yet" } as const;

export function EstimateCard({ readiness, prediction, reason, subject }: { readiness: Readiness; prediction: Prediction | null; reason?: string | null; subject: string }) {
  return (
    <Card className="p-5" data-testid="estimate-card">
      <h2 className="font-serif text-[22px] leading-tight">Likely performance</h2>
      {!readiness.ready ? (
        <div data-testid="estimate-not-ready">
          <p className="mt-2 text-sm font-medium">Not enough evidence yet</p>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">Estimates stay off until this workspace has {readiness.creatives.need} creatives linked to images with 1,000+ impressions each, and {readiness.conversions.need} conversions across them. Anything earlier would be a guess.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div><p className="mb-1 text-xs tabular-nums text-muted-foreground" data-testid="estimate-progress-creatives">{readiness.creatives.have} of {readiness.creatives.need} linked creatives</p><Progress value={(readiness.creatives.have / readiness.creatives.need) * 100} /></div>
            <div><p className="mb-1 text-xs tabular-nums text-muted-foreground" data-testid="estimate-progress-conversions">{fmtInt(Math.min(readiness.conversions.have, 1e9))} of {readiness.conversions.need} conversions</p><Progress value={(readiness.conversions.have / readiness.conversions.need) * 100} /></div>
          </div>
        </div>
      ) : !prediction ? (
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground" data-testid="estimate-no-neighbours">{reason ?? `Fewer than three past creatives look enough like ${subject} to estimate from, so there is no range for it.`}</p>
      ) : (
        <div data-testid="estimate-range">
          <p className="mt-2 font-serif text-[30px] leading-none tabular-nums">{fmtPct(prediction.ctr.low)} to {fmtPct(prediction.ctr.high)} <span className="font-sans text-sm text-muted-foreground">CTR</span></p>
          {prediction.cvr && <p className="mt-1 text-sm tabular-nums text-muted-foreground">Conversion rate {fmtPct(prediction.cvr.low)} to {fmtPct(prediction.cvr.high)}</p>}
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">The lowest and highest results among the {prediction.based_on.creatives} past creatives whose images look most like {subject} ({fmtInt(prediction.based_on.impressions)} impressions in total). A range from similar ads, not a forecast: audience, budget and timing will move it.</p>
          <ul className="mt-3 grid gap-1 text-xs tabular-nums text-muted-foreground">{prediction.neighbours.map((n) => <li key={n.creative_id}>{n.name} · CTR {fmtPct(n.ctr)} · similarity {n.similarity.toFixed(2)}</li>)}</ul>
        </div>
      )}
    </Card>
  );
}

export function CreativeView({ id }: { id: string }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const [picking, setPicking] = useState(false);
  const q = useQuery({ queryKey: ["performance-creative", ws.id, id], queryFn: () => apiFetch<Detail>(`/api/performance/creatives/${id}?workspace_id=${ws.id}`) });
  const back = <Link href={`/w/${ws.slug}/performance`} className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> All creatives</Link>;

  async function link(assetId: string | null) {
    try {
      await apiFetch(`/api/performance/creatives/${id}/link`, { method: "POST", body: JSON.stringify({ workspace_id: ws.id, asset_id: assetId }) });
      toast.success(assetId ? "Linked" : "Unlinked");
      setPicking(false);
      void qc.invalidateQueries({ queryKey: ["performance-creative", ws.id, id] });
      void qc.invalidateQueries({ queryKey: ["performance", ws.id] });
      void qc.invalidateQueries({ queryKey: ["performance-variations", ws.id, id] });
    } catch (e) {
      toast.error(e);
    }
  }

  if (q.isLoading) return <div className="p-8">{back}<Skeleton className="mb-6 h-12 w-96" /><Skeleton className="h-80" /></div>;
  if (q.error) return <div className="p-8">{back}<ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const d = q.data!;
  const t = d.totals;
  const f = d.fatigue;
  const bands = [
    ...(f.baseline ? [{ from: f.baseline.from, to: f.baseline.to, label: "First 7 days" }] : []),
    ...(f.recent ? [{ from: f.recent.from, to: f.recent.to, label: "Latest 7 days" }] : []),
  ];
  const hasFreq = d.series.some((p) => p.frequency !== null);

  return (
    <div className="p-8">
      {back}
      <PageHeader title={d.creative.name} description={[PLATFORM_LABEL[d.creative.platform as Platform] ?? d.creative.platform, d.creative.campaign_name, d.creative.adset_name].filter(Boolean).join(" · ")} />
      <PerformanceNav />
      <div className="grid gap-6 xl:grid-cols-[300px_1fr]">
        <aside className="grid content-start gap-4">
          <Card className="overflow-hidden" data-testid="creative-image">
            {d.asset ? (
              <>
                <img src={d.asset.url} alt={d.asset.title ?? d.creative.name} className="w-full" />
                <div className="p-4 text-sm">
                  <p data-testid="detail-link-source">{d.creative.link_source === "manual" ? "Linked by hand" : d.creative.link_source === "auto_id" ? "Matched by Atelier id" : d.creative.link_source === "auto_file" ? "Matched by file name" : "Matched by ad name"}</p>
                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground">To match future imports automatically, put <span className="font-mono text-foreground" data-testid="atelier-tag">{atelierTag(d.asset.id)}</span> in the ad name or file name.</p>
                  {editor && <div className="mt-3 flex gap-2"><Button size="sm" variant="outline" onClick={() => setPicking(true)} data-testid="change-link">Change</Button><Button size="sm" variant="ghost" onClick={() => link(null)} data-testid="unlink">Unlink</Button></div>}
                </div>
              </>
            ) : (
              <div className="p-5 text-sm">
                <p className="font-medium">Not linked to an image</p>
                <p className="mt-1 leading-relaxed text-muted-foreground">Link the library image that ran as this ad to see taste and brand match, compare visual characteristics and make variations.</p>
                {editor && <Button size="sm" className="mt-3" onClick={() => setPicking(true)} data-testid="detail-link-image">Link an image</Button>}
              </div>
            )}
          </Card>
          <Card className="p-4" data-testid="detail-signals">
            <h2 className="mb-3 text-sm font-medium">Three separate signals</h2>
            <div className="grid gap-4">
              <Signal label={d.signals?.taste.basis === "personal" ? "Taste match · your personal profile" : "Taste match · workspace profile"} score={d.signals?.taste.score ?? null} missing={d.signals?.taste.missing ?? "Link an image first"} />
              <Signal label="Brand match" score={d.signals?.brand.score ?? null} missing={d.signals?.brand.missing ?? "Link an image first"} />
              <div><p className="eyebrow text-muted-foreground">Performance</p><p className="mt-0.5 text-sm tabular-nums">CTR {fmtPct(t.ctr)}{d.workspace_ctr !== null && <span className="text-muted-foreground"> · workspace {fmtPct(d.workspace_ctr)}</span>}</p><p className="text-xs tabular-nums text-muted-foreground">{fmtInt(t.impressions)} impressions</p></div>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">Never blended into one score: what you like, what looks like the brand, and what sold are different questions.</p>
          </Card>
        </aside>

        <div className="grid content-start gap-6">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label="Spend" value={fmtMoney(t.spend)} note={`${fmtInt(t.impressions)} impressions · ${t.days} days`} />
            <Stat label="Click-through rate" value={fmtPct(t.ctr)} note={`${fmtInt(t.clicks)} clicks / ${fmtInt(t.impressions)} impressions`} />
            <Stat label={t.cac.basis === "conversions" ? "Cost per conversion" : "Acquisition cost"} value={t.cac.value === null ? "Not available" : fmtMoney(t.cac.value)} note={t.cac.basis === "new_customers" ? `${fmtInt(t.cac.n)} new customers` : t.cac.basis === "conversions" ? `${fmtInt(t.cac.n)} conversions; new customers not reported` : "No conversions reported"} />
            <Stat label="Return on ad spend" value={t.roas.value === null ? "Not available" : fmtX(t.roas.value)} note={t.roas.missing === "no_revenue_reported" ? "No revenue reported for this ad" : t.roas.missing === "no_spend" ? "No spend next to the revenue" : `${fmtMoney(t.revenue)} revenue`} />
          </div>

          <Card className="p-5" data-testid="fatigue-card">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="font-serif text-[22px] leading-tight">Fatigue</h2>
              <Badge tone={FATIGUE_TONE[f.status]} data-testid="fatigue-status">{FATIGUE_LABEL[f.status]}</Badge>
            </div>
            <p className="mt-2 text-sm leading-relaxed" data-testid="fatigue-reason">{f.reason}</p>
            {d.series.length > 1 ? (
              <div className="mt-4 grid gap-4">
                <LineChart testId="ctr-chart" title="Click-through rate by day" bands={bands} format={(v) => `${(v * 100).toFixed(2)}%`} points={d.series.map((p) => ({ day: p.day, value: p.impressions > 0 ? p.clicks / p.impressions : null }))} />
                {hasFreq && <LineChart testId="frequency-chart" title="Frequency by day" height={110} format={(v) => v.toFixed(2)} points={d.series.map((p) => ({ day: p.day, value: p.frequency }))} />}
              </div>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">Only one day of results, so there is no trend to draw.</p>
            )}
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground" data-testid="fatigue-rule"><span className="text-foreground">The rule.</span> {d.fatigue_rule}</p>
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-muted-foreground">Daily numbers</summary>
              <div className="mt-2 max-h-64 overflow-y-auto rounded-md border border-border">
                <table className="w-full text-xs tabular-nums"><thead className="sticky top-0 border-b border-border bg-white text-muted-foreground"><tr>{["Day", "Impressions", "Clicks", "CTR", "Frequency"].map((h) => <th key={h} scope="col" className="px-2 py-1.5 text-left font-normal">{h}</th>)}</tr></thead>
                  <tbody>{d.series.map((p) => <tr key={p.day} className="border-b border-border last:border-0"><td className="px-2 py-1">{p.day}</td><td className="px-2 py-1">{fmtInt(p.impressions)}</td><td className="px-2 py-1">{fmtInt(p.clicks)}</td><td className="px-2 py-1">{p.impressions > 0 ? fmtPct(p.clicks / p.impressions) : "n/a"}</td><td className="px-2 py-1">{p.frequency === null ? "n/a" : p.frequency.toFixed(2)}</td></tr>)}</tbody></table>
              </div>
            </details>
          </Card>

          <Variations id={id} detail={d} />
          {d.asset && editor && <AbBuilder id={id} name={d.creative.name} />}
          <EstimateCard readiness={d.readiness} prediction={d.prediction} subject="this one" />

          {d.by_audience.length > 0 && (
            <Card className="p-5">
              <h2 className="font-serif text-[22px] leading-tight">By audience</h2>
              <table className="mt-3 w-full text-sm tabular-nums" data-testid="creative-audiences"><thead className="border-b border-border"><tr>{["Audience", "Spend", "Impressions", "CTR", "Conversions"].map((h) => <th key={h} scope="col" className="eyebrow px-2 py-2 text-left font-normal text-muted-foreground">{h}</th>)}</tr></thead>
                <tbody>{d.by_audience.map((a) => <tr key={a.audience} className="border-b border-border last:border-0"><td className="px-2 py-2">{a.audience}</td><td className="px-2 py-2">{fmtMoney(a.spend)}</td><td className="px-2 py-2">{fmtInt(a.impressions)}</td><td className="px-2 py-2">{a.impressions > 0 ? fmtPct(a.clicks / a.impressions) : "n/a"}</td><td className="px-2 py-2">{fmtInt(a.conversions)}</td></tr>)}</tbody></table>
            </Card>
          )}
        </div>
      </div>
      <AssetPicker open={picking} onOpenChange={setPicking} title="Link an image" description={`Which library image ran as "${d.creative.name}"?`} onPick={(assetId) => link(assetId)} />
    </div>
  );
}

function Variations({ id, detail }: { id: string; detail: Detail }) {
  const ws = useWorkspace();
  const editor = canEdit(ws);
  const qc = useQueryClient();
  const key = ["performance-variations", ws.id, id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Proposals>(`/api/performance/creatives/${id}/variations?workspace_id=${ws.id}`) });
  const [writing, setWriting] = useState(false);
  const [started, setStarted] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);

  async function write() {
    setWriting(true);
    try {
      const r = await apiFetch<Proposals>(`/api/performance/creatives/${id}/variations`, { method: "POST", body: JSON.stringify({ workspace_id: ws.id }) });
      qc.setQueryData(key, r);
      setStarted({});
    } catch (e) {
      toast.error(e);
    } finally {
      setWriting(false);
    }
  }
  async function generate(i: number, p: VariationProposal) {
    setBusy(i);
    try {
      const r = await apiFetch<{ generation_id: string; credits: number }>(`/api/performance/creatives/${id}/generate`, { method: "POST", body: JSON.stringify({ workspace_id: ws.id, prompt: p.prompt, title: p.title }) });
      setStarted((s) => ({ ...s, [i]: r.generation_id }));
      toast.info(`Generating 2 variations. ${r.credits} credits used.`);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="p-5" data-testid="variations-card">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-serif text-[22px] leading-tight">Variations</h2>
        {q.data?.eligible && <SourceBadge source={q.data.draft ? "local" : q.data.source} />}
        {q.data?.eligible && editor && <Button size="sm" variant="outline" className="ml-auto" onClick={write} loading={writing} data-testid="write-proposals">{q.data.draft ? "Write proposals for this ad" : "Write again"}</Button>}
      </div>
      {q.isLoading ? <Skeleton className="mt-3 h-24" /> : q.error ? <div className="mt-3"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : !q.data!.eligible ? (
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground" data-testid="variations-ineligible">
          {!q.data!.linked ? "Link this ad to an image to make variations of it." : `Variations are proposed for top performers only: at least 2,000 impressions and 20 clicks, and a CTR at or above the workspace average (${fmtPct(detail.workspace_ctr)}). This ad has ${fmtInt(detail.totals.impressions)} impressions, ${fmtInt(detail.totals.clicks)} clicks and CTR ${fmtPct(detail.totals.ctr)}.`}
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">This ad is a top performer ({fmtInt(detail.totals.impressions)} impressions, CTR {fmtPct(detail.totals.ctr)} against {fmtPct(detail.workspace_ctr)}). Each proposal changes one thing so the result stays comparable.</p>
          <ol className="mt-4 grid gap-3" data-testid="proposals">
            {q.data!.proposals.map((p, i) => (
              <li key={i} className="rounded-md border border-border p-4" data-testid="proposal">
                <h3 className="text-sm font-medium">{p.title}</h3>
                <dl className="mt-2 grid gap-1.5 text-sm leading-relaxed">
                  <div><dt className="eyebrow inline text-muted-foreground">Keep </dt><dd className="inline">{p.keep}</dd></div>
                  <div><dt className="eyebrow inline text-muted-foreground">Change </dt><dd className="inline">{p.change}</dd></div>
                  <div><dt className="eyebrow inline text-muted-foreground">Why </dt><dd className="inline text-muted-foreground">{p.why}</dd></div>
                </dl>
                <div className="mt-3">
                  {started[i] ? <GenerationResult id={started[i]!} /> : editor ? <Button size="sm" variant="outline" loading={busy === i} onClick={() => generate(i, p)} data-testid="generate-variation">Generate 2 variations · 2 credits</Button> : null}
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
    </Card>
  );
}

export function AbBuilder({ id, name, initialVariable, onCreated }: { id: string; name: string; initialVariable?: AbVariable; onCreated?: () => void }) {
  const ws = useWorkspace();
  const [variable, setVariable] = useState<AbVariable>(initialVariable ?? "background");
  const [picked, setPicked] = useState<number[]>([0]);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(false);
  async function run() {
    setBusy(true);
    try {
      const r = await apiFetch<{ id: string; credits: number; variants: number }>("/api/performance/tests", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, creative_id: id, variable, options: picked }) });
      toast.success(`Test set started: ${r.variants} variants including the original. ${r.credits} credits used.`);
      setCreated(true);
      onCreated?.();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="p-5" data-testid="ab-builder">
      <h2 className="font-serif text-[22px] leading-tight">A/B test variants</h2>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">Pick one variable. Each variant changes only that, and the original is the control, so a difference in results can be put down to it.</p>
      <div className="mt-4"><Segmented label="Variable to test" testId="ab-variable" value={variable} onChange={(v) => { setVariable(v); setPicked([0]); setCreated(false); }} options={AB_VARIABLES.map((v) => ({ value: v, label: AB_LABEL[v] }))} /></div>
      <fieldset className="mt-4 grid gap-2">
        <legend className="eyebrow mb-1 text-muted-foreground">Variants to generate</legend>
        {AB_OPTIONS[variable].map((o, i) => (
          <label key={o.label} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={picked.includes(i)} data-testid={`ab-option-${i}`}
            onChange={(e) => setPicked((p) => (e.target.checked ? [...p, i].sort() : p.filter((x) => x !== i)))} />
            <span>{o.label}<span className="block text-xs text-muted-foreground">{o.change}</span></span></label>
        ))}
      </fieldset>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button onClick={run} loading={busy} disabled={picked.length === 0} data-testid="create-test-set">Generate {picked.length} variant{picked.length === 1 ? "" : "s"} · {picked.length} credit{picked.length === 1 ? "" : "s"}</Button>
        {created && <Link href={`/w/${ws.slug}/performance/tests`} className="text-sm underline underline-offset-4" data-testid="view-test-set">View the test set</Link>}
        <span className="text-xs text-muted-foreground">Named &quot;{name.slice(0, 40)} / {AB_LABEL[variable].toLowerCase()} test&quot;</span>
      </div>
    </Card>
  );
}
