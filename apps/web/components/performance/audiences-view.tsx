"use client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card, ErrorState, Input, Label, PageHeader, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { fmtInt, fmtMoney, fmtPct, fmtX } from "@/lib/performance/metrics";
import { GenerationResult } from "./generation-result";
import { PerformanceNav } from "./nav";
import type { Overview } from "./types";

interface Audience {
  id: string; name: string; notes: string; source: string;
  totals: { spend: number; impressions: number; clicks: number; conversions: number; revenue: number | null; spend_with_revenue: number; creatives: number } | null;
  best: { creative_id: string; name: string; asset_id: string | null; impressions: number; clicks: number } | null;
}

export function AudiencesView() {
  const ws = useWorkspace();
  const editor = canEdit(ws);
  const q = useQuery({ queryKey: ["performance-audiences", ws.id], queryFn: () => apiFetch<{ audiences: Audience[] }>(`/api/performance/audiences?workspace_id=${ws.id}`) });
  const ov = useQuery({ queryKey: ["performance", ws.id, "", "", ""], queryFn: () => apiFetch<Overview>(`/api/performance?workspace_id=${ws.id}`) });
  const linked = (ov.data?.creatives ?? []).filter((c) => c.asset).map((c) => ({ id: c.id, name: c.name }));
  const [name, setName] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    setBusy(true);
    try {
      await apiFetch("/api/performance/audiences", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, name, notes }) });
      setName("");
      setNotes("");
      void q.refetch();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-8">
      <PageHeader title="Audiences" description="Named segments, how each one responded, and a version of a creative made for one of them. Segments come from an audience column in your imports, or you add them here." />
      <PerformanceNav />
      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
        <section aria-label="Audiences">
          {q.isLoading ? <Skeleton className="h-64" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data!.audiences.length === 0 ? (
            <p className="rounded-lg border border-border bg-white p-6 text-sm leading-relaxed text-muted-foreground" data-testid="audiences-empty">No audiences yet. Import a file with an audience column (the generic sample has one), or add a segment by hand.</p>
          ) : (
            <ul className="grid gap-4" data-testid="audiences">{q.data!.audiences.map((a) => <li key={a.id}><AudienceCard a={a} linked={linked} currency={ov.data?.currency ?? "USD"} editor={editor} onChange={() => void q.refetch()} /></li>)}</ul>
          )}
        </section>
        {editor && (
          <aside><Card className="p-5">
            <h2 className="font-serif text-[22px] leading-tight">Add an audience</h2>
            <div className="mt-3 grid gap-3">
              <div><Label htmlFor="aud-name">Name</Label><Input id="aud-name" className="mt-1" value={name} onChange={(e) => setName(e.target.value)} placeholder="Gift buyers" data-testid="audience-name" /></div>
              <div><Label htmlFor="aud-notes">Who they are and what they respond to</Label><Textarea id="aud-notes" className="mt-1" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Buying for someone else in December; want it to look like a present." data-testid="audience-notes" /></div>
              <Button onClick={add} loading={busy} disabled={name.trim().length === 0} data-testid="add-audience">Add audience</Button>
              <p className="text-xs leading-relaxed text-muted-foreground">Notes are passed to the image model when you make a version for this audience. Describe the group, not individual people.</p>
            </div>
          </Card></aside>
        )}
      </div>
    </div>
  );
}

function AudienceCard({ a, linked, currency, editor, onChange }: { a: Audience; linked: { id: string; name: string }[]; currency: string; editor: boolean; onChange: () => void }) {
  const ws = useWorkspace();
  const [notes, setNotes] = useState(a.notes);
  const [saving, setSaving] = useState(false);
  const bestLinked = a.best && linked.some((c) => c.id === a.best!.creative_id) ? a.best.creative_id : undefined;
  const [picked, setCreative] = useState("");
  // The overview (which says what is linked) can arrive after this card first renders, so the default is derived, not stored.
  const creative = picked && linked.some((c) => c.id === picked) ? picked : bestLinked ?? linked[0]?.id ?? "";
  const [generation, setGeneration] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = a.totals;

  async function save() {
    setSaving(true);
    try {
      await apiFetch(`/api/performance/audiences/${a.id}`, { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, notes }) });
      toast.success("Notes saved");
      onChange();
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  }
  async function version() {
    setBusy(true);
    try {
      const r = await apiFetch<{ generation_id: string; credits: number }>(`/api/performance/audiences/${a.id}/version`, { method: "POST", body: JSON.stringify({ workspace_id: ws.id, creative_id: creative }) });
      setGeneration(r.generation_id);
      toast.info(`Generating a version. ${r.credits} credit used.`);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="p-5" data-testid="audience">
      <div className="flex flex-wrap items-center gap-3"><h2 className="font-medium" data-testid="audience-title">{a.name}</h2><Badge>{a.source === "import" ? "From imports" : "Added by hand"}</Badge></div>
      {t ? (
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-5" data-testid="audience-totals">
          <div><dt className="eyebrow text-muted-foreground">Spend</dt><dd className="mt-1 tabular-nums">{fmtMoney(t.spend, currency)}</dd></div>
          <div><dt className="eyebrow text-muted-foreground">Impressions</dt><dd className="mt-1 tabular-nums">{fmtInt(t.impressions)}</dd></div>
          <div><dt className="eyebrow text-muted-foreground">CTR</dt><dd className="mt-1 tabular-nums">{t.impressions > 0 ? fmtPct(t.clicks / t.impressions) : "n/a"}</dd></div>
          <div><dt className="eyebrow text-muted-foreground">Conv. rate</dt><dd className="mt-1 tabular-nums">{t.clicks > 0 ? fmtPct(t.conversions / t.clicks) : "n/a"}<span className="block text-xs text-muted-foreground">{fmtInt(t.conversions)} conversions</span></dd></div>
          <div><dt className="eyebrow text-muted-foreground">ROAS</dt><dd className="mt-1 tabular-nums">{t.revenue !== null && t.spend_with_revenue > 0 ? fmtX(t.revenue / t.spend_with_revenue) : "n/a"}<span className="block text-xs text-muted-foreground">{t.creatives} creatives</span></dd></div>
        </dl>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">No results are tagged with this audience yet.</p>
      )}
      {a.best && <p className="mt-3 text-sm text-muted-foreground" data-testid="audience-best">Highest CTR with this audience: {a.best.name} ({fmtPct(a.best.clicks / a.best.impressions)} over {fmtInt(a.best.impressions)} impressions).</p>}
      <div className="mt-4"><Label htmlFor={`notes-${a.id}`}>Notes for generation</Label>
        <Textarea id={`notes-${a.id}`} className="mt-1" rows={2} value={notes} disabled={!editor} onChange={(e) => setNotes(e.target.value)} placeholder="Who they are and what they respond to" data-testid="audience-notes-edit" />
        {editor && notes !== a.notes && <Button size="sm" variant="outline" className="mt-2" onClick={save} loading={saving} data-testid="save-notes">Save notes</Button>}
      </div>
      {editor && (
        <div className="mt-4 border-t border-border pt-4">
          {linked.length === 0 ? <p className="text-sm text-muted-foreground">Link an ad to a library image to make a version for this audience.</p> : (
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor={`creative-${a.id}`} className="text-sm font-normal text-muted-foreground">Make a version of</Label>
              <Select id={`creative-${a.id}`} value={creative} onChange={(e) => setCreative(e.target.value)} data-testid="audience-creative">{linked.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
              <Button size="sm" onClick={version} loading={busy} data-testid="audience-version">Make a version for this audience · 1 credit</Button>
            </div>
          )}
          {generation && <div className="mt-3"><GenerationResult id={generation} /></div>}
        </div>
      )}
    </Card>
  );
}
