"use client";
/** A17 and version comparison: the story of one profile, version by version, with restore and side-by-side compare. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { History } from "lucide-react";
import type { TastePaletteEntry } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { DIMENSIONS, DIMENSION_LABEL, type DimensionKey } from "@/lib/taste/model";
import type { VersionDiff } from "@/lib/taste/timeline";
import { PaletteStrip, TasteNav, TrackSelect, useTrackParam } from "./taste-nav";

interface Entry {
  id: string; version: number; created_at: string; is_active: boolean; reason: string; reason_label: string; note: string | null; summary: string;
  parent_version: number | null; palette: TastePaletteEntry[]; rule_count: number; source_asset_count: number;
  evaluation: { pairs: number; correct: number } | null;
}
interface Timeline { track: { id: string; name: string; kind: string; is_default: boolean }; entries: Entry[]; held_out_pairs: number }
interface Side { id: string; version: number; created_at: string; palette: TastePaletteEntry[]; style_brief: string; negative_brief: string; mood: string[]; rules: Record<DimensionKey, string[]>; reason_label: string }
interface Comparison { older: Side; newer: Side; diff: VersionDiff; summary: string }

export function EvolutionView() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const { qs, track } = useTrackParam();
  const [chosen, setChosen] = useState<string[]>([]);
  const [restoring, setRestoring] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["taste-timeline", ws.id, track], queryFn: () => apiFetch<Timeline>(`/api/taste/timeline?workspace_id=${ws.id}${qs}`) });
  const cmp = useQuery({
    queryKey: ["taste-version-compare", ws.id, chosen],
    queryFn: () => apiFetch<Comparison>(`/api/taste/timeline?workspace_id=${ws.id}${qs}&a=${chosen[0]}&b=${chosen[1]}`),
    enabled: chosen.length === 2,
  });
  const editor = canEdit(ws);

  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c.slice(-1), id]));
  async function restore(e: Entry) {
    setRestoring(e.id);
    try {
      await apiFetch("/api/taste", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: "restore", profile_id: e.id }) });
      toast.success(`Restored version ${e.version} as a new version`);
      setChosen([]);
      await qc.invalidateQueries({ queryKey: ["taste-timeline", ws.id] });
      void qc.invalidateQueries({ queryKey: ["taste", ws.id] });
    } catch (err) {
      toast.error(err);
    } finally {
      setRestoring(null);
    }
  }

  return (
    <div className="p-8">
      <PageHeader title="Evolution" description={q.data ? `How ${q.data.track.name} has changed, version by version. Nothing is ever overwritten: any version can be restored.` : "How this profile has changed, version by version."} actions={<TrackSelect />} />
      <TasteNav current="evolution" />
      {q.isLoading ? (
        <div className="grid max-w-3xl gap-6" aria-busy="true"><Skeleton className="h-24" /><Skeleton className="h-24" /><Skeleton className="h-24" /></div>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.data!.entries.length === 0 ? (
        <EmptyState icon={<History className="size-8" />} title="No versions yet" description="The timeline starts when this profile is first built. Add images, or rate drafts made with it." />
      ) : (
        <div className="grid gap-10 xl:grid-cols-[minmax(0,44rem)_minmax(0,1fr)]">
          <div>
            <p className="mb-5 text-sm text-muted-foreground" data-testid="timeline-hint">
              {chosen.length === 2 ? "Comparing two versions." : chosen.length === 1 ? "Choose one more version to compare." : "Tick two versions to see them side by side."}
              {chosen.length > 0 && <button className="ml-2 underline underline-offset-4" onClick={() => setChosen([])}>Clear</button>}
            </p>
            <ol className="relative grid gap-8 border-l border-border pl-6" data-testid="timeline">
              {q.data!.entries.map((e) => (
                <li key={e.id} className="relative" data-testid="timeline-entry" data-version={e.version}>
                  <span className={`absolute -left-[29px] top-2 size-2.5 rounded-full ${e.is_active ? "bg-accent" : "bg-border"}`} aria-hidden />
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h2 className="font-serif text-[26px] leading-none">Version {e.version}</h2>
                    <span className="eyebrow text-muted-foreground">{e.reason_label}</span>
                    {e.is_active && <Badge tone="success">current</Badge>}
                    <span className="text-xs text-muted-foreground">{formatDate(e.created_at)}</span>
                  </div>
                  <p className="mt-2 text-sm leading-relaxed" data-testid="timeline-summary">{e.summary}</p>
                  {e.note && <p className="mt-1 text-xs text-muted-foreground">{e.note}</p>}
                  <PaletteStrip palette={e.palette} className="mt-3 max-w-md" />
                  <p className="mt-2 text-xs text-muted-foreground" data-testid="timeline-evaluation">
                    {e.rule_count} rule{e.rule_count === 1 ? "" : "s"} ·{" "}
                    {e.evaluation
                      ? `On ${e.evaluation.pairs} held-out comparison${e.evaluation.pairs === 1 ? "" : "s"}, this version ranked the image you picked higher ${e.evaluation.correct} time${e.evaluation.correct === 1 ? "" : "s"}.`
                      : "Not evaluated yet: there are no held-out comparisons for this profile."}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-4 text-[13px]">
                    <label className="flex cursor-pointer items-center gap-2">
                      <input type="checkbox" className="size-4 accent-[var(--color-accent)]" checked={chosen.includes(e.id)} onChange={() => toggle(e.id)} data-testid="timeline-compare-check" />
                      Compare
                    </label>
                    {!e.is_active && editor && <Button size="sm" variant="outline" onClick={() => restore(e)} loading={restoring === e.id} data-testid="timeline-restore">Restore this version</Button>}
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <aside aria-live="polite">
            {chosen.length === 2 && (cmp.isLoading ? <Skeleton className="h-64" /> : cmp.error ? <ErrorState error={cmp.error} onRetry={() => cmp.refetch()} /> : cmp.data && <VersionCompare c={cmp.data} />)}
          </aside>
        </div>
      )}
    </div>
  );
}

function VersionCompare({ c }: { c: Comparison }) {
  const col = (s: Side, other: Side, mark: "added" | "removed") => (
    <div className="min-w-0">
      <h3 className="font-serif text-[22px] leading-tight">Version {s.version}</h3>
      <p className="text-xs text-muted-foreground">{formatDate(s.created_at)} · {s.reason_label}</p>
      <PaletteStrip palette={s.palette} className="mt-3" />
      {DIMENSIONS.map((d) => (
        <div key={d} className="mt-4">
          <p className="eyebrow text-muted-foreground">{DIMENSION_LABEL[d]}</p>
          {s.rules[d].length === 0 ? <p className="mt-1 text-xs text-muted-foreground">No rules.</p> : (
            <ul className="mt-1 grid gap-1 text-sm leading-snug">
              {s.rules[d].map((r) => {
                const changed = !other.rules[d].some((x) => x.trim().toLowerCase() === r.trim().toLowerCase());
                return <li key={r} className={changed ? (mark === "added" ? "text-success" : "text-muted-foreground line-through decoration-danger/60") : ""} data-changed={changed || undefined}>{changed && <span className="sr-only">{mark === "added" ? "Added: " : "Removed: "}</span>}{r}</li>;
              })}
            </ul>
          )}
        </div>
      ))}
      <p className="eyebrow mt-4 text-muted-foreground">Brief</p>
      <p className="mt-1 line-clamp-6 text-sm leading-relaxed text-muted-foreground">{s.style_brief || "No brief."}</p>
    </div>
  );
  return (
    <section className="sticky top-6" data-testid="version-compare">
      <p className="mb-4 text-sm leading-relaxed" data-testid="version-compare-summary">{c.summary}</p>
      <div className="grid gap-8 sm:grid-cols-2">
        {col(c.older, c.newer, "removed")}
        {col(c.newer, c.older, "added")}
      </div>
    </section>
  );
}
