"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Check, Download, LayoutGrid, Sparkles, Wand2 } from "lucide-react";
import { CHANNELS, getPreset, type ChannelId } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { GenerationGrid, type Generation } from "@/components/studio/generation-grid";
import { ExportResult, useExport, type ExportView } from "@/components/export/export-dialog";
import { STATUS_LABEL } from "./campaigns-list";

interface CampaignData {
  campaign: { id: string; workspace_id: string; name: string; brief: string | null; channels: ChannelId[]; status: string; source_board_id: string | null; board_name: string | null; favorite_ids: string[] };
  generations: Generation[];
  exports: ExportView[];
  export_presets: string[];
  generation_preset: string;
}

const STEPS = ["Brief", "Generate 12", "Pick favourites", "All sizes → ZIP"];

export function CampaignDetail({ id }: { id: string }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const q = useQuery({
    queryKey: ["campaign", id],
    queryFn: () => apiFetch<CampaignData>(`/api/campaigns/${id}`),
    refetchInterval: (s) => (s.state.data?.generations.some((g) => g.status === "queued" || g.status === "running") || s.state.data?.exports.some((e) => e.status !== "done" && e.status !== "failed") ? 2000 : false),
  });
  const [favs, setFavs] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState<"generate" | "export" | null>(null);
  const [exportId, setExportId] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ex = useExport(exportId);

  useEffect(() => {
    if (q.data && favs === null) setFavs(new Set(q.data.campaign.favorite_ids));
  }, [q.data, favs]);
  useEffect(() => {
    if (!exportId && q.data?.exports[0]) setExportId(q.data.exports[0].id);
  }, [q.data, exportId]);
  useEffect(() => {
    if (ex.data?.status === "done") void qc.invalidateQueries({ queryKey: ["campaign", id] });
  }, [ex.data?.status, qc, id]);

  if (q.isLoading) return <div className="p-8"><Skeleton className="mb-4 h-10 w-80" /><Skeleton className="h-96" /></div>;
  if (q.error) return <div className="p-8"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const { campaign: c, generations, export_presets } = q.data!;
  const picked = favs ?? new Set<string>();
  const done = generations.filter((g) => g.status === "done");
  const running = generations.some((g) => g.status === "queued" || g.status === "running");
  const step = c.status === "done" ? 4 : c.status === "exporting" ? 4 : picked.size > 0 ? 3 : done.length ? 3 : generations.length ? 2 : 2;

  async function generate() {
    setBusy("generate");
    try {
      await apiFetch(`/api/campaigns/${id}`, { method: "POST", body: JSON.stringify({ action: "generate", count: 12 }) });
      void qc.invalidateQueries({ queryKey: ["campaign", id] });
      void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }

  function toggle(assetId: string) {
    const next = new Set(picked);
    const adding = !next.has(assetId);
    if (adding) next.add(assetId);
    else next.delete(assetId);
    setFavs(next);
    if (adding) void apiFetch("/api/taste/feedback", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, asset_id: assetId, rating: "favorite" }) }).catch(() => undefined);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      apiFetch(`/api/campaigns/${id}`, { method: "POST", body: JSON.stringify({ action: "favorites", asset_ids: [...next] }) })
        .then(() => qc.invalidateQueries({ queryKey: ["campaign", id] }))
        .catch((e: unknown) => toast.error(e));
    }, 400);
  }

  async function exportAll() {
    setBusy("export");
    try {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        await apiFetch(`/api/campaigns/${id}`, { method: "POST", body: JSON.stringify({ action: "favorites", asset_ids: [...picked] }) });
      }
      const r = await apiFetch<{ export_id: string }>(`/api/campaigns/${id}`, { method: "POST", body: JSON.stringify({ action: "export", file_format: "jpg" }) });
      setExportId(r.export_id);
      void qc.invalidateQueries({ queryKey: ["campaign", id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="p-8">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href={`/w/${ws.slug}/campaigns`} className="text-sm text-muted-foreground underline">Campaigns</Link>
          <h1 className="mt-1 font-serif text-[30px] leading-tight">{c.name}</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{c.brief}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
            {c.channels.map((ch) => <Badge key={ch}>{CHANNELS[ch]?.label ?? ch}</Badge>)}
            {c.source_board_id && <Link href={`/w/${ws.slug}/boards/${c.source_board_id}`} className="ml-2 flex items-center gap-1 underline"><LayoutGrid className="size-3" /> {c.board_name ?? "Moodboard"}</Link>}
          </div>
        </div>
        <Badge tone={c.status === "done" ? "success" : "accent"} data-testid="campaign-status">{STATUS_LABEL[c.status] ?? c.status}</Badge>
      </div>

      <ol className="mb-8 grid grid-cols-4 gap-2 text-xs" aria-label="Campaign steps">
        {STEPS.map((s, i) => (
          <li key={s} className={cn("flex items-center gap-2 rounded-md border px-3 py-2", step > i + 1 || (c.status === "done" && i === 3) ? "border-success/40 bg-success/5" : step === i + 1 ? "border-primary bg-white font-medium" : "text-muted-foreground")}>
            <span className="flex size-5 items-center justify-center rounded-full border">{step > i + 1 || (c.status === "done" && i === 3) ? <Check className="size-3" /> : i + 1}</span>{s}
          </li>
        ))}
      </ol>

      <section className="mb-10">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-serif text-[22px] leading-tight">Options <span className="text-sm font-normal text-muted-foreground">— generated at {getPreset(q.data!.generation_preset)?.label ?? q.data!.generation_preset}, using the moodboard as references</span></h2>
          {editor && (
            <Button onClick={generate} loading={busy === "generate"} disabled={running} variant={done.length ? "outline" : "default"} data-testid="campaign-generate">
              <Wand2 /> {done.length ? "Generate 12 more" : "Generate 12 options"} · 12 credits
            </Button>
          )}
        </div>
        {generations.length === 0 ? (
          <EmptyState icon={<Sparkles className="size-8" />} title="No options yet" description="We'll generate 12 on-brand options from your brief, your taste profile and the moodboard's images." />
        ) : (
          <div className="grid gap-6">
            {generations.map((g) => (
              <div key={g.id}>
                <GenerationGrid generationId={g.id} columns={4} selectable={editor} selected={picked} onToggle={toggle} />
              </div>
            ))}
          </div>
        )}
        {done.length > 0 && <p className="mt-3 text-sm text-muted-foreground">Click images to pick favourites — {picked.size} picked. Favourites also teach your taste profile.</p>}
      </section>

      <Card className="p-5" data-testid="campaign-export">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-serif text-[22px] leading-tight">Expand to every size</h2>
            <p className="text-sm text-muted-foreground">{picked.size} favourite{picked.size === 1 ? "" : "s"} × {export_presets.length} size{export_presets.length === 1 ? "" : "s"} = {picked.size * export_presets.length} files: {export_presets.map((p) => getPreset(p)?.label ?? p).join(", ")}</p>
          </div>
          {editor && (
            <Button onClick={exportAll} loading={busy === "export"} disabled={picked.size === 0} data-testid="campaign-export-btn">
              <Download /> Expand & export ZIP
            </Button>
          )}
        </div>
        {exportId && <div className="mt-4 border-t pt-4"><ExportResult ex={ex.data} error={ex.error} total={picked.size * export_presets.length} /></div>}
      </Card>
    </div>
  );
}
