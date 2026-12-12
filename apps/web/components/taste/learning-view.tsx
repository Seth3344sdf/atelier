"use client";
/**
 * Learning controls for one profile: conflicts and their one-click resolutions (A21), the signal
 * weights and the experimentation setting, single interactions that can be kept out of learning,
 * and the profile translated for four fields (A23).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/choice";
import { ErrorState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import type { Conflict } from "@/lib/taste/conflicts";
import { CATEGORIES, CATEGORY_LABEL, type Translations } from "@/lib/taste/translate";
import { TasteNav, TrackSelect, pct, useTrackParam } from "./taste-nav";

type ConflictRow = Omit<Conflict, "evidence"> & { evidence: { text: string; assetId?: string; thumb_url?: string }[] };

export function LearningView() {
  const ws = useWorkspace();
  const { qs, track } = useTrackParam();
  const conflicts = useQuery({ queryKey: ["taste-conflicts", ws.id, track], queryFn: () => apiFetch<{ conflicts: ConflictRow[]; dismissed: number; approvals: number }>(`/api/taste/conflicts?workspace_id=${ws.id}${qs}`) });
  return (
    <div className="p-8">
      <PageHeader title="Learning" description="What this profile learns from, how much each thing counts, and where its preferences contradict each other." actions={<TrackSelect />} />
      <TasteNav current="learning" count={{ learning: conflicts.data?.conflicts.length }} />
      <div className="grid gap-16">
        <Conflicts q={conflicts} trackId={track} />
        <Weights trackId={track} qs={qs} />
        <Interactions trackId={track} qs={qs} />
        <TranslationsSection trackId={track} qs={qs} />
      </div>
    </div>
  );
}

const sectionHead = (title: string, text: string) => (
  <>
    <h2 className="font-serif text-[32px] leading-tight">{title}</h2>
    <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">{text}</p>
  </>
);

function Conflicts({ q, trackId }: { q: ReturnType<typeof useQuery<{ conflicts: ConflictRow[]; dismissed: number; approvals: number }>>; trackId: string | null }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const [busy, setBusy] = useState<string | null>(null);
  async function resolve(c: ConflictRow, key: string) {
    setBusy(`${c.id}:${key}`);
    try {
      const r = await apiFetch<{ applied: string }>("/api/taste/conflicts", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, track_id: trackId ?? undefined, conflict_id: c.id, resolution: key }) });
      toast.success(`Done: ${r.applied}`);
      await qc.invalidateQueries({ queryKey: ["taste-conflicts", ws.id] });
      void qc.invalidateQueries({ queryKey: ["taste", ws.id] });
      void qc.invalidateQueries({ queryKey: ["taste-signals", ws.id] });
    } catch (e) {
      toast.error(e);
      void q.refetch();
    } finally {
      setBusy(null);
    }
  }
  return (
    <section aria-label="Conflicts" data-testid="conflicts">
      {sectionHead("Conflicts", "Rules that contradict each other, approvals that break something the profile rules out, and locks that your recent approvals no longer follow.")}
      <div className="mt-6" aria-live="polite">
        {q.isLoading ? <Skeleton className="h-32 max-w-3xl" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data!.conflicts.length === 0 ? (
          <p className="text-sm" data-testid="conflicts-empty">
            No conflicts found. Checked the rules of the profile, its locks and your last {q.data!.approvals} approved image{q.data!.approvals === 1 ? "" : "s"}.
            {q.data!.dismissed > 0 && <span className="text-muted-foreground"> {q.data!.dismissed} you chose to leave as {q.data!.dismissed === 1 ? "it is" : "they are"}.</span>}
          </p>
        ) : (
          <ul className="grid max-w-3xl gap-10" data-testid="conflict-list">
            {q.data!.conflicts.map((c) => (
              <li key={c.id} data-testid="conflict" data-kind={c.kind}>
                <h3 className="font-serif text-[22px] leading-snug">{c.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{c.detail}</p>
                <ul className={`mt-3 ${c.evidence.some((e) => e.thumb_url) ? "flex flex-wrap gap-3" : "grid gap-1.5"}`} data-testid="conflict-evidence">
                  {c.evidence.map((e, i) => e.thumb_url ? (
                    <li key={i} className="w-28"><img src={e.thumb_url} alt={e.text} className="aspect-square w-full rounded-md object-cover" /><p className="mt-1 line-clamp-2 text-[11px] leading-snug text-muted-foreground">{e.text}</p></li>
                  ) : (
                    <li key={i} className="border-l-2 border-border pl-3 text-sm">{e.text}</li>
                  ))}
                </ul>
                {editor && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {c.resolutions.map((r, i) => (
                      <Button key={r.key} size="sm" variant={i === 0 ? "outline" : "ghost"} onClick={() => resolve(c, r.key)} loading={busy === `${c.id}:${r.key}`} disabled={busy !== null} data-testid={`conflict-resolve-${r.key}`}>{r.label}</Button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

interface WeightRow { kind: string; label: string; intent: "intentional" | "passive"; value: number; default: number; min: number; max: number; changed: boolean }
interface SettingsResponse { experimentation: number; weights: WeightRow[] }

function Weights({ trackId, qs }: { trackId: string | null; qs: string }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const key = ["taste-settings", ws.id, trackId];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<SettingsResponse>(`/api/taste/settings?workspace_id=${ws.id}${qs}`) });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [exp, setExp] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = Object.keys(draft).length > 0 || exp !== null;

  async function save(reset = false) {
    setBusy(true);
    try {
      const weights = reset ? null : Object.fromEntries((q.data?.weights ?? []).map((w) => [w.kind, draft[w.kind] !== undefined && draft[w.kind] !== "" ? Number(draft[w.kind]) : w.value]).filter(([, v]) => Number.isFinite(v as number)));
      const r = await apiFetch<SettingsResponse>("/api/taste/settings", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, track_id: trackId ?? undefined, weights, experimentation: reset ? undefined : exp ?? undefined }) });
      qc.setQueryData(key, r);
      setDraft({});
      setExp(null);
      toast.success(reset ? "Back to the default weights" : "Saved. The next rebuild and the next predictions use these.");
      void qc.invalidateQueries({ queryKey: ["taste", ws.id] });
      void qc.invalidateQueries({ queryKey: ["taste-signals", ws.id] });
      void qc.invalidateQueries({ queryKey: ["taste-recommendations", ws.id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  const fmt = (n: number) => (n > 0 ? `+${n}` : String(n).replace("-", "−"));
  return (
    <section aria-label="Weights" data-testid="weights">
      {sectionHead("What each signal is worth", "Points per signal. What you tell Atelier on purpose counts for more than what it notices. A passive skip can lower an image toward zero but is never read as a dislike, whatever you set here.")}
      {q.isLoading ? <Skeleton className="mt-6 h-64 max-w-2xl" /> : q.error ? <div className="mt-6"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : (
        <>
          <table className="mt-6 w-full max-w-2xl text-sm" data-testid="weights-table">
            <thead><tr className="text-left text-xs text-muted-foreground"><th className="pb-2 font-normal">Signal</th><th className="pb-2 font-normal">Kind</th><th className="pb-2 text-right font-normal">Default</th><th className="pb-2 text-right font-normal">This profile</th></tr></thead>
            <tbody>
              {q.data!.weights.map((w) => (
                <tr key={w.kind} className="border-t border-border/60" data-testid="weight-row" data-kind={w.kind}>
                  <td className="py-2"><label htmlFor={`w-${w.kind}`}>{w.label}</label></td>
                  <td className="py-2 text-muted-foreground">{w.intent === "intentional" ? "on purpose" : "noticed"}</td>
                  <td className="py-2 text-right font-mono tabular-nums text-muted-foreground">{fmt(w.default)}</td>
                  <td className="py-2 text-right">
                    <input
                      id={`w-${w.kind}`} type="number" inputMode="decimal" step={0.1} min={w.min} max={w.max} disabled={!editor}
                      value={draft[w.kind] ?? String(w.value)} onChange={(e) => setDraft({ ...draft, [w.kind]: e.target.value })}
                      title={`Between ${w.min} and ${w.max}`} data-testid="weight-input"
                      className={`h-8 w-20 rounded-md border bg-transparent px-2 text-right font-mono tabular-nums ${w.changed ? "border-accent/60" : "border-border"}`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 max-w-2xl text-xs text-muted-foreground">Each weight has a range (hover a field). A value outside it is pulled back to the nearest allowed value when you save.</p>
          <div className="mt-8 max-w-2xl">
            <label htmlFor="experimentation" className="text-sm font-medium">Experimentation: <span data-testid="experimentation-value">{pct(exp ?? q.data!.experimentation)}</span></label>
            <input id="experimentation" type="range" min={0} max={1} step={0.1} disabled={!editor} value={exp ?? q.data!.experimentation} onChange={(e) => setExp(Number(e.target.value))} className="mt-2 block w-full max-w-md accent-[var(--color-accent)]" data-testid="experimentation" />
            <p className="mt-1 text-xs text-muted-foreground">How far recommendations stray from what is proven. At 0% they stay close to the profile; at 100% they favour images you have not used that differ from it.</p>
          </div>
          {editor && (
            <div className="mt-5 flex flex-wrap gap-2">
              <Button onClick={() => save()} loading={busy} disabled={!dirty} data-testid="weights-save">Save</Button>
              <Button variant="ghost" onClick={() => save(true)} disabled={busy || !q.data!.weights.some((w) => w.changed)} data-testid="weights-reset">Restore the default weights</Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

interface SignalRow { id: string; kind: string; label: string; weight: number; source: string; note: string | null; excluded: boolean; created_at: string; mine: boolean; thumb_url: string | null }

function Interactions({ trackId, qs }: { trackId: string | null; qs: string }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const key = ["taste-signals", ws.id, trackId];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<{ total: number; excluded: number; signals: SignalRow[] }>(`/api/taste/signals?workspace_id=${ws.id}${qs}&limit=30`) });
  async function toggle(s: SignalRow) {
    try {
      await apiFetch("/api/taste/signals", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, signal_id: s.id, excluded: !s.excluded }) });
      await qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ["taste-conflicts", ws.id] });
    } catch (e) {
      toast.error(e);
    }
  }
  return (
    <section aria-label="Interactions" data-testid="interactions">
      {sectionHead("Recent interactions", "Everything this profile has recorded lately. Switch one off to keep it out of learning: it stays in the list, but counts for nothing in rebuilds, predictions and recommendations.")}
      {q.isLoading ? <Skeleton className="mt-6 h-40 max-w-3xl" /> : q.error ? <div className="mt-6"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : q.data!.signals.length === 0 ? (
        <p className="mt-6 text-sm" data-testid="interactions-empty">Nothing recorded yet. Saves, ratings, exports and marked parts of images will appear here.</p>
      ) : (
        <>
          <p className="mt-4 text-xs text-muted-foreground" data-testid="interactions-count">Showing the latest {q.data!.signals.length} of {q.data!.total}. {q.data!.excluded} kept out of learning.</p>
          <ul className="mt-3 grid max-w-3xl divide-y divide-border/60" data-testid="interaction-list">
            {q.data!.signals.map((s) => (
              <li key={s.id} className={`flex items-center gap-4 py-2.5 ${s.excluded ? "opacity-60" : ""}`} data-testid="interaction" data-kind={s.kind} data-excluded={s.excluded}>
                {s.thumb_url ? <img src={s.thumb_url} alt="" className="size-11 shrink-0 rounded-sm object-cover" /> : <span className="size-11 shrink-0 rounded-sm bg-muted" aria-hidden />}
                <span className="min-w-0 flex-1 text-sm">
                  {s.label} <span className="font-mono text-xs tabular-nums text-muted-foreground">{s.weight > 0 ? "+" : ""}{String(s.weight).replace("-", "−")}</span>
                  <span className="block truncate text-xs text-muted-foreground">{formatDate(s.created_at)} · {s.mine ? "you" : "a teammate"} · from {s.source}{s.note ? ` · “${s.note}”` : ""}</span>
                </span>
                {editor ? <Toggle checked={!s.excluded} onChange={() => void toggle(s)} testId="interaction-toggle">{s.excluded ? "Kept out" : "Learning from it"}</Toggle> : <span className="text-xs text-muted-foreground">{s.excluded ? "Kept out" : "Counts"}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function TranslationsSection({ trackId, qs }: { trackId: string | null; qs: string }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const [busy, setBusy] = useState(false);
  const key = ["taste-translations", ws.id, trackId];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<{ translations: Translations | null; profile_version: number | null; track: { name: string } }>(`/api/taste/translate?workspace_id=${ws.id}${qs}`) });
  async function run() {
    setBusy(true);
    try {
      const r = await apiFetch<{ translations: Translations }>("/api/taste/translate", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, track_id: trackId ?? undefined }) });
      qc.setQueryData(key, { ...q.data!, translations: r.translations });
      toast.success(r.translations.source === "claude" ? "Translated" : "Translated with the basic version (Claude was not available)");
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  const t = q.data?.translations;
  return (
    <section aria-label="Translate this taste" data-testid="translations">
      {sectionHead("Translate this taste", "The same profile expressed for fashion, interiors, photography and graphic design. When a prompt is clearly about one of them, its rules are added to the prompt.")}
      {q.isLoading ? <Skeleton className="mt-6 h-40" /> : q.error ? <div className="mt-6"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : (
        <>
          {q.data!.profile_version === null ? (
            <p className="mt-6 text-sm" data-testid="translations-empty">{q.data!.track.name} has not learned anything yet, so there is nothing to translate.</p>
          ) : !t ? (
            <p className="mt-6 text-sm" data-testid="translations-empty">Not translated yet.</p>
          ) : (
            <>
              <p className="mt-4 text-xs text-muted-foreground" data-testid="translations-source">
                {t.source === "claude" ? `Written by Claude from version ${t.profile_version}.` : `Basic version: the profile's own rules re-addressed to each field, from version ${t.profile_version}. No new advice was written.`}
                {q.data!.profile_version !== t.profile_version && ` The profile is now at version ${q.data!.profile_version}; translate again to bring this up to date.`}
              </p>
              <div className="mt-6 grid gap-x-10 gap-y-8 md:grid-cols-2 xl:grid-cols-4">
                {CATEGORIES.map((c) => (
                  <div key={c} data-testid="translation" data-category={c}>
                    <h3 className="border-b border-border pb-1.5 font-serif text-[22px] leading-tight">{CATEGORY_LABEL[c]}</h3>
                    {t[c].summary && <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t[c].summary}</p>}
                    {t[c].rules.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">The profile has no rules that carry over.</p> : <ul className="mt-3 grid gap-2 text-sm leading-snug">{t[c].rules.map((r) => <li key={r}>{r}</li>)}</ul>}
                  </div>
                ))}
              </div>
            </>
          )}
          {editor && q.data!.profile_version !== null && (
            <Button className="mt-6" variant={t ? "outline" : "default"} onClick={run} loading={busy} data-testid="translate-run">{t ? "Translate again" : "Translate"}</Button>
          )}
          {editor && q.data!.profile_version !== null && <p className="mt-2 text-xs text-muted-foreground">Uses one Claude request when Claude is available. No credits.</p>}
        </>
      )}
    </section>
  );
}
