"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, ErrorState, Input, Label, PageHeader, Select, Skeleton, Spinner, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { AB_LABEL, AB_VARIABLES, type AbVariable } from "@/lib/performance/variations";
import { fmtInt, fmtMoney } from "@/lib/performance/metrics";
import { AbBuilder } from "./creative-view";
import { PerformanceNav } from "./nav";
import type { Overview } from "./types";

interface Variant { label: string; name: string; control: boolean; asset_id: string | null; status: string; error: string | null; thumb_url: string | null; instruction: string | null }
interface TestSet { id: string; name: string; variable: AbVariable; hypothesis: string; variants: Variant[]; split: { percent: number[]; impressions_per_variant: number | null }; stopping_rule: string; created_at: string }
interface PlanRow { id: string; name: string; platform: string; variants: { label: string }[]; currency: string; daily_cap: number; total_cap: number; end_date: string; status: string; checklist: string[]; stop_rules: { max_cost_per_conversion?: number | null; min_ctr?: number | null; min_impressions: number } }

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

export function TestsView() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const params = useSearchParams();
  const wanted = params.get("variable");
  const initialVariable = (AB_VARIABLES as readonly string[]).includes(wanted ?? "") ? (wanted as AbVariable) : undefined;
  const sets = useQuery({
    queryKey: ["performance-tests", ws.id],
    queryFn: () => apiFetch<{ sets: TestSet[] }>(`/api/performance/tests?workspace_id=${ws.id}`),
    refetchInterval: (s) => (s.state.data?.sets.some((x) => x.variants.some((v) => v.status === "queued" || v.status === "running")) ? 2500 : false),
  });
  const plans = useQuery({ queryKey: ["performance-plans", ws.id], queryFn: () => apiFetch<{ plans: PlanRow[] }>(`/api/performance/plans?workspace_id=${ws.id}`) });
  const ov = useQuery({ queryKey: ["performance", ws.id, "", "", ""], queryFn: () => apiFetch<Overview>(`/api/performance?workspace_id=${ws.id}`) });
  const linked = (ov.data?.creatives ?? []).filter((c) => c.asset);
  const [creativeId, setCreativeId] = useState("");
  const chosen = linked.find((c) => c.id === creativeId) ?? linked[0];
  const [planFor, setPlanFor] = useState<{ name: string; variants: string[]; testSetId: string | null } | null>(null);
  const [launching, setLaunching] = useState<PlanRow | null>(null);

  async function exportPlan(p: PlanRow) {
    try {
      const res = await fetch(`/api/performance/plans/${p.id}/export?workspace_id=${ws.id}`);
      if (!res.ok) throw new Error("Could not export the plan");
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "test-plan.csv";
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
      void plans.refetch();
    } catch (e) {
      toast.error(e);
    }
  }

  return (
    <div className="p-8">
      <PageHeader title="Tests" description="A/B test sets that change one variable at a time, and test plans with spending caps you set. Nothing is sent to an ad platform unless you launch it and type the cap." />
      <PerformanceNav />
      <div className="grid gap-8">
        {editor && (
          <section aria-label="New test set">
            <h2 className="mb-3 font-serif text-[22px] leading-tight">New test set</h2>
            {ov.isLoading ? <Skeleton className="h-40" /> : linked.length === 0 ? (
              <p className="rounded-lg border border-border bg-white p-6 text-sm leading-relaxed text-muted-foreground" data-testid="tests-need-link">A test set starts from an ad that is linked to a library image. <Link className="underline underline-offset-4" href={`/w/${ws.slug}/performance`}>Import results and link an image</Link> first.</p>
            ) : (
              <div className="grid gap-3">
                <div className="flex items-center gap-2"><Label htmlFor="test-creative" className="text-sm font-normal text-muted-foreground">Start from</Label>
                  <Select id="test-creative" value={chosen?.id ?? ""} onChange={(e) => setCreativeId(e.target.value)} data-testid="test-creative">{linked.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></div>
                {chosen && <AbBuilder key={chosen.id} id={chosen.id} name={chosen.name} initialVariable={initialVariable} onCreated={() => void qc.invalidateQueries({ queryKey: ["performance-tests", ws.id] })} />}
              </div>
            )}
          </section>
        )}

        <section aria-label="Test sets">
          <h2 className="mb-3 font-serif text-[22px] leading-tight">Test sets</h2>
          {sets.isLoading ? <Skeleton className="h-40" /> : sets.error ? <ErrorState error={sets.error} onRetry={() => sets.refetch()} /> : sets.data!.sets.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="test-sets-empty">No test sets yet.</p>
          ) : (
            <ul className="grid gap-4" data-testid="test-sets">
              {sets.data!.sets.map((s) => (
                <li key={s.id}><Card className="p-5" data-testid="test-set">
                  <div className="flex flex-wrap items-center gap-3"><h3 className="font-medium" data-testid="test-set-name">{s.name}</h3><Badge>Test set · {AB_LABEL[s.variable]}</Badge><span className="ml-auto text-xs text-muted-foreground">{formatDate(s.created_at)}</span></div>
                  <p className="mt-1 text-sm text-muted-foreground">{s.hypothesis}</p>
                  <ul className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
                    {s.variants.map((v, i) => (
                      <li key={v.label} data-testid="test-variant" data-status={v.status}>
                        <div className="flex aspect-square items-center justify-center overflow-hidden rounded-md border border-border bg-muted">
                          {v.thumb_url ? <img src={v.thumb_url} alt={v.name} className="size-full object-cover" /> : v.status === "failed" ? <span className="px-2 text-center text-xs text-danger">Failed{v.error ? `: ${v.error}` : ""}</span> : <Spinner />}
                        </div>
                        <p className="mt-1.5 text-sm">{v.label}</p>
                        <p className="text-xs tabular-nums text-muted-foreground">{s.split.percent[i] ?? 0}% of budget{v.control ? " · unchanged original" : ""}</p>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-4 text-sm leading-relaxed" data-testid="stopping-rule"><span className="eyebrow text-muted-foreground">Stopping rule </span>{s.stopping_rule}</p>
                  {editor && <Button size="sm" variant="outline" className="mt-4" onClick={() => setPlanFor({ name: s.name, variants: s.variants.map((v) => v.name), testSetId: s.id })} data-testid="plan-from-set">Plan a test with spending caps</Button>}
                </Card></li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Test plans">
          <div className="mb-3 flex items-center gap-3"><h2 className="font-serif text-[22px] leading-tight">Test plans</h2>
            {editor && <Button size="sm" variant="outline" className="ml-auto" onClick={() => setPlanFor({ name: "", variants: ["A (control)", "B"], testSetId: null })} data-testid="new-plan">New plan</Button>}</div>
          {plans.isLoading ? <Skeleton className="h-32" /> : plans.error ? <ErrorState error={plans.error} onRetry={() => plans.refetch()} /> : plans.data!.plans.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="plans-empty">No plans yet. A plan holds the variants, a daily cap, a total cap, an end date and stop rules.</p>
          ) : (
            <ul className="grid gap-4" data-testid="plans">
              {plans.data!.plans.map((p) => (
                <li key={p.id}><Card className="p-5" data-testid="plan">
                  <div className="flex flex-wrap items-center gap-3"><h3 className="font-medium">{p.name}</h3><Badge tone={p.status === "launched" ? "success" : "default"} data-testid="plan-status">{p.status === "draft" ? "Draft" : p.status === "exported" ? "Exported" : p.status === "launched" ? "Launched (paused on the platform)" : p.status}</Badge></div>
                  <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-4">
                    <div><dt className="eyebrow text-muted-foreground">Daily cap</dt><dd className="mt-1 tabular-nums">{fmtMoney(p.daily_cap, p.currency)}</dd></div>
                    <div><dt className="eyebrow text-muted-foreground">Total cap</dt><dd className="mt-1 tabular-nums" data-testid="plan-total-cap">{fmtMoney(p.total_cap, p.currency)}</dd></div>
                    <div><dt className="eyebrow text-muted-foreground">Ends</dt><dd className="mt-1 tabular-nums">{p.end_date}</dd></div>
                    <div><dt className="eyebrow text-muted-foreground">Variants</dt><dd className="mt-1">{p.variants.length}</dd></div>
                  </dl>
                  <details className="mt-3 text-sm"><summary className="cursor-pointer text-muted-foreground">Set-up checklist</summary>
                    <ol className="mt-2 grid list-decimal gap-1.5 pl-5 leading-relaxed" data-testid="plan-checklist">{p.checklist.map((c) => <li key={c}>{c}</li>)}</ol></details>
                  {editor && (
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" onClick={() => exportPlan(p)} data-testid="export-plan"><Download /> Export CSV</Button>
                      {ws.role === "owner" && p.status !== "launched" && <Button size="sm" variant="ghost" onClick={() => setLaunching(p)} data-testid="launch-plan">Launch on {p.platform === "meta" ? "Meta" : p.platform === "tiktok" ? "TikTok" : "Google"}</Button>}
                    </div>
                  )}
                </Card></li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {planFor && <PlanDialog initial={planFor} currency={ov.data?.currency ?? "USD"} onClose={() => setPlanFor(null)} onSaved={() => { setPlanFor(null); void plans.refetch(); }} />}
      {launching && <LaunchDialog plan={launching} onClose={() => setLaunching(null)} onDone={() => { setLaunching(null); void plans.refetch(); }} />}
    </div>
  );
}

function PlanDialog({ initial, currency, onClose, onSaved }: { initial: { name: string; variants: string[]; testSetId: string | null }; currency: string; onClose: () => void; onSaved: () => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState(initial.name);
  const [platform, setPlatform] = useState("meta");
  const [variants, setVariants] = useState(initial.variants.join("\n"));
  const [daily, setDaily] = useState("");
  const [total, setTotal] = useState("");
  const [end, setEnd] = useState(inDays(14));
  const [maxCpa, setMaxCpa] = useState("");
  const [minCtr, setMinCtr] = useState("");
  const [minImpr, setMinImpr] = useState("1000");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labels = variants.split("\n").map((v) => v.trim()).filter(Boolean);
  const d = Number(daily);
  const t = Number(total);
  const problems = [
    name.trim().length < 2 && "Give the plan a name.",
    labels.length < 2 && "List at least two variants, one per line.",
    !(d > 0) && "Set a daily cap.",
    !(t > 0) && "Set a total cap.",
    d > 0 && t > 0 && t < d && "The total cap cannot be lower than the daily cap.",
    end <= inDays(0) && "The end date must be after today.",
  ].filter(Boolean) as string[];

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/api/performance/plans", { method: "POST", body: JSON.stringify({
        workspace_id: ws.id, name: name.trim(), platform, test_set_id: initial.testSetId, variants: labels.slice(0, 6).map((label) => ({ label })), currency,
        daily_cap: d, total_cap: t, end_date: end,
        stop_rules: { max_cost_per_conversion: maxCpa ? Number(maxCpa) : null, min_ctr: minCtr ? Number(minCtr) / 100 : null, min_impressions: Number(minImpr) || 0 },
      }) });
      toast.success("Plan saved. Nothing has been sent to any ad platform.");
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the plan");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Test plan" description="Saving a plan spends nothing. The caps are limits Atelier will never exceed if you launch, and the figures in the export if you set it up by hand.">
        <div className="grid gap-3" data-testid="plan-form">
          <div><Label htmlFor="plan-name">Name</Label><Input id="plan-name" className="mt-1" value={name} onChange={(e) => setName(e.target.value)} data-testid="plan-name" /></div>
          <div><Label htmlFor="plan-platform">Platform</Label><div><Select id="plan-platform" className="mt-1" value={platform} onChange={(e) => setPlatform(e.target.value)}><option value="meta">Meta Ads</option><option value="tiktok">TikTok Ads</option><option value="google">Google Ads</option></Select></div></div>
          <div><Label htmlFor="plan-variants">Variants, one per line</Label><Textarea id="plan-variants" className="mt-1" rows={3} value={variants} onChange={(e) => setVariants(e.target.value)} data-testid="plan-variants" /></div>
          <div className="grid grid-cols-3 gap-3">
            <div><Label htmlFor="plan-daily">Daily cap ({currency})</Label><Input id="plan-daily" className="mt-1" inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} data-testid="plan-daily" /></div>
            <div><Label htmlFor="plan-total">Total cap ({currency})</Label><Input id="plan-total" className="mt-1" inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} data-testid="plan-total" /></div>
            <div><Label htmlFor="plan-end">End date</Label><Input id="plan-end" className="mt-1" type="date" min={inDays(1)} value={end} onChange={(e) => setEnd(e.target.value)} data-testid="plan-end" /></div>
          </div>
          <fieldset className="grid grid-cols-3 gap-3"><legend className="eyebrow mb-1 text-muted-foreground">Pause a variant when (optional)</legend>
            <div><Label htmlFor="plan-cpa" className="font-normal">Cost per conversion above</Label><Input id="plan-cpa" className="mt-1" inputMode="decimal" value={maxCpa} onChange={(e) => setMaxCpa(e.target.value)} data-testid="plan-cpa" /></div>
            <div><Label htmlFor="plan-ctr" className="font-normal">CTR below (%)</Label><Input id="plan-ctr" className="mt-1" inputMode="decimal" value={minCtr} onChange={(e) => setMinCtr(e.target.value)} /></div>
            <div><Label htmlFor="plan-impr" className="font-normal">After impressions</Label><Input id="plan-impr" className="mt-1" inputMode="numeric" value={minImpr} onChange={(e) => setMinImpr(e.target.value)} /></div>
          </fieldset>
          {d > 0 && t > 0 && t >= d && <p className="text-xs text-muted-foreground">At most {fmtMoney(d, currency)} a day and {fmtMoney(t, currency)} in total, ending {end}. At the daily cap the total is reached after {fmtInt(Math.ceil(t / d))} days.</p>}
          {problems.length > 0 && <p className="text-xs text-muted-foreground" data-testid="plan-problems">{problems[0]}</p>}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button onClick={save} loading={busy} disabled={problems.length > 0} data-testid="save-plan">Save plan</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LaunchDialog({ plan, onClose, onDone }: { plan: PlanRow; onClose: () => void; onDone: () => void }) {
  const ws = useWorkspace();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = Math.round(Number(typed.replace(/[\s,$€£]/g, "")) * 100) === Math.round(plan.total_cap * 100) && typed.trim() !== "";
  async function launch() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/api/performance/plans/${plan.id}/launch`, { method: "POST", body: JSON.stringify({ workspace_id: ws.id, typed_cap: typed }) });
      toast.success("Created on the platform as a paused campaign with the spending limit set.");
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Launch failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Launch "${plan.name}"`} description="This creates a paused campaign in your connected ad account with a hard spending limit. It needs a connected account that allows managing ads.">
        <div className="grid gap-3" data-testid="launch-dialog">
          <p className="text-sm leading-relaxed">The most this test can spend is <strong className="tabular-nums">{fmtMoney(plan.total_cap, plan.currency)}</strong> in total and <strong className="tabular-nums">{fmtMoney(plan.daily_cap, plan.currency)}</strong> a day, ending {plan.end_date}.</p>
          <div><Label htmlFor="launch-cap">Type the total cap ({plan.total_cap.toFixed(2)}) to confirm</Label><Input id="launch-cap" className="mt-1" inputMode="decimal" value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="launch-cap" autoComplete="off" /></div>
          {error && <p role="alert" className="rounded-md border border-danger/25 bg-danger/5 p-3 text-sm text-danger" data-testid="launch-error">{error}</p>}
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="danger" onClick={launch} loading={busy} disabled={!matches} data-testid="confirm-launch">Launch with this cap</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
