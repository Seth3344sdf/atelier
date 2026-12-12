"use client";
/** A18 and A19: how close two profiles are, dimension by dimension, and blending 2 to 3 into a new one. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Blend } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Input, Label, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import type { TrackComparison } from "@/lib/taste/insights";
import type { BlendConflict } from "@/lib/taste/compare";
import { DIMENSIONS, DIMENSION_LABEL, TRACK_KINDS, TRACK_KIND_LABEL, type TrackKind } from "@/lib/taste/model";
import { TasteNav, pct } from "./taste-nav";
import { useTasteTracks, type TrackOption } from "./taste-picker";

const label = (t: TrackOption) => `${t.name}${t.is_default ? "" : ` · ${TRACK_KIND_LABEL[t.kind].toLowerCase()}`}${t.version === null ? " (nothing learned yet)" : ""}`;

export function CompareView() {
  const ws = useWorkspace();
  const tracks = useTasteTracks();
  const list = tracks.data?.tracks ?? [];
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const first = a || list[0]?.id || "";
  const second = b || list.find((t) => t.id !== first)?.id || "";
  const q = useQuery({
    queryKey: ["taste-compare", ws.id, first, second],
    queryFn: () => apiFetch<TrackComparison>(`/api/taste/compare?workspace_id=${ws.id}&a=${first}&b=${second}`),
    enabled: Boolean(first && second && first !== second),
  });

  return (
    <div className="p-8">
      <PageHeader title="Compare and blend" description="See where two taste profiles agree and where they pull apart, or make a new profile from two or three." />
      <TasteNav current="compare" />
      {tracks.isLoading ? (
        <Skeleton className="h-64" />
      ) : tracks.error ? (
        <ErrorState error={tracks.error} onRetry={() => tracks.refetch()} />
      ) : list.length < 2 ? (
        <EmptyState
          icon={<Blend className="size-8" />}
          title="One profile so far"
          description="Comparing needs two. Create a personal, professional or client profile on the Brand page, then come back."
          action={<Button asChild variant="outline"><Link href={`/w/${ws.slug}/taste`}>Go to the Brand page</Link></Button>}
        />
      ) : (
        <div className="grid gap-14">
          <section aria-label="Compare two profiles">
            <div className="flex flex-wrap items-end gap-4">
              <div className="grid gap-1.5"><Label htmlFor="cmp-a">First profile</Label>
                <Select id="cmp-a" className="h-9 min-w-52" value={first} onChange={(e) => setA(e.target.value)} data-testid="compare-a">{list.map((t) => <option key={t.id} value={t.id}>{label(t)}</option>)}</Select>
              </div>
              <div className="grid gap-1.5"><Label htmlFor="cmp-b">Second profile</Label>
                <Select id="cmp-b" className="h-9 min-w-52" value={second} onChange={(e) => setB(e.target.value)} data-testid="compare-b">{list.map((t) => <option key={t.id} value={t.id}>{label(t)}</option>)}</Select>
              </div>
            </div>
            <div className="mt-8" aria-live="polite">
              {first === second ? (
                <p className="text-sm text-muted-foreground" data-testid="compare-same">Choose two different profiles.</p>
              ) : q.isLoading ? (
                <Skeleton className="h-48" />
              ) : q.error ? (
                <ErrorState error={q.error} onRetry={() => q.refetch()} />
              ) : q.data && <ComparisonResult c={q.data} />}
            </div>
          </section>
          {canEdit(ws) && <BlendForm tracks={list} />}
        </div>
      )}
    </div>
  );
}

function ComparisonResult({ c }: { c: TrackComparison }) {
  return (
    <div data-testid="compare-result">
      {c.enough && c.percent !== null ? (
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <p className="font-serif text-[72px] leading-none" data-testid="compare-percent">{c.percent}%</p>
          <p className="max-w-xl pb-2 text-sm leading-relaxed">{c.summary}</p>
        </div>
      ) : (
        <p className="font-serif text-[26px] leading-snug" data-testid="compare-not-enough">{c.summary}</p>
      )}
      <p className="mt-2 text-xs text-muted-foreground" data-testid="compare-basis">
        Based on {c.basis.rulesA} rules and {c.basis.coloursA} colours in {c.a.name}, {c.basis.rulesB} rules and {c.basis.coloursB} colours in {c.b.name}. Derived from rules and palettes only; no images are compared.
      </p>
      {c.sharedColours.length > 0 && (
        <div className="mt-5 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Colours in common</span>
          {c.sharedColours.map((s) => <span key={s.a} className="inline-flex items-center gap-1 font-mono text-xs"><span className="size-4 rounded-sm border border-border" style={{ background: s.a }} />{s.a.toUpperCase()}</span>)}
        </div>
      )}
      <div className="mt-8 grid gap-x-10 gap-y-8 md:grid-cols-2 xl:grid-cols-3">
        {DIMENSIONS.map((d) => {
          const x = c.dimensions[d];
          return (
            <div key={d} data-testid="compare-dimension" data-dimension={d}>
              <div className="flex items-baseline justify-between border-b border-border pb-1.5">
                <h3 className="font-serif text-[22px] leading-tight">{DIMENSION_LABEL[d]}</h3>
                <span className="text-sm tabular-nums text-muted-foreground">{x.score === null ? "no view on one side" : pct(x.score)}</span>
              </div>
              {x.disagreements.map((p) => (
                <div key={`${p.a}|${p.b}`} className="mt-3 text-sm" data-testid="compare-disagreement">
                  <p className="eyebrow text-danger">Pull apart</p>
                  <p className="mt-1"><span className="text-muted-foreground">{c.a.name}:</span> {p.a}</p>
                  <p><span className="text-muted-foreground">{c.b.name}:</span> {p.b}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{p.why}</p>
                </div>
              ))}
              {x.agreements.map((p) => (
                <div key={`${p.a}|${p.b}`} className="mt-3 text-sm" data-testid="compare-agreement">
                  <p className="eyebrow text-success">Agree</p>
                  <p className="mt-1">{p.a}</p>
                  {p.a !== p.b && <p className="text-muted-foreground">{p.b}</p>}
                </div>
              ))}
              {(x.onlyA.length > 0 || x.onlyB.length > 0) && (
                <details className="mt-3 text-sm">
                  <summary className="cursor-pointer text-muted-foreground">Only one of them has a view ({x.onlyA.length + x.onlyB.length})</summary>
                  <ul className="mt-2 grid gap-1">
                    {x.onlyA.map((r) => <li key={`a${r}`}><span className="text-muted-foreground">{c.a.name}:</span> {r}</li>)}
                    {x.onlyB.map((r) => <li key={`b${r}`}><span className="text-muted-foreground">{c.b.name}:</span> {r}</li>)}
                  </ul>
                </details>
              )}
              {x.score === null && x.onlyA.length + x.onlyB.length === 0 && <p className="mt-3 text-xs text-muted-foreground">Neither profile has rules here.</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface BlendResponse { track: { id: string; name: string }; blend: { sources: { name: string; weight: number }[]; conflicts: BlendConflict[]; rules: { text: string }[] } }

function BlendForm({ tracks }: { tracks: TrackOption[] }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const ready = tracks.filter((t) => t.version !== null);
  const [rows, setRows] = useState<{ id: string; weight: number }[]>([]);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<TrackKind>("professional");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<BlendResponse | null>(null);
  const sources = rows.length ? rows : ready.slice(0, 2).map((t) => ({ id: t.id, weight: 50 }));
  const total = sources.reduce((n, s) => n + s.weight, 0) || 1;
  const set = (i: number, patch: Partial<{ id: string; weight: number }>) => setRows(sources.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const distinct = new Set(sources.map((s) => s.id)).size === sources.length;

  async function create() {
    setBusy(true);
    try {
      const r = await apiFetch<BlendResponse>("/api/taste/compare", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, name: name.trim(), kind, sources: sources.map((s) => ({ track_id: s.id, weight: s.weight })) }) });
      setDone(r);
      setName("");
      toast.success(`Created ${r.track.name}`);
      void qc.invalidateQueries({ queryKey: ["taste-tracks", ws.id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Blend profiles" className="max-w-3xl" data-testid="blend-form">
      <h2 className="font-serif text-[32px] leading-tight">Blend</h2>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
        A new profile made from two or three. Rules are merged and keep a note of where they came from; where two rules contradict each other, the heavier profile wins and the conflict is listed. The result is an ordinary profile you can edit, lock and generate with. It copies rules and colours, never images.
      </p>
      {ready.length < 2 ? (
        <p className="mt-5 text-sm" data-testid="blend-not-ready">Blending needs two profiles that have learned something. {ready.length === 1 ? `Only ${ready[0]!.name} has so far.` : "None has yet."}</p>
      ) : (
        <>
          <div className="mt-6 grid gap-4">
            {sources.map((s, i) => (
              <div key={i} className="flex flex-wrap items-center gap-4" data-testid="blend-source">
                <Select aria-label={`Profile ${i + 1}`} className="h-9 min-w-52" value={s.id} onChange={(e) => set(i, { id: e.target.value })}>{ready.map((t) => <option key={t.id} value={t.id}>{label(t)}</option>)}</Select>
                <label className="flex items-center gap-3 text-sm">
                  <span className="sr-only">Weight of profile {i + 1}</span>
                  <input type="range" min={10} max={90} step={5} value={s.weight} onChange={(e) => set(i, { weight: Number(e.target.value) })} className="w-40 accent-[var(--color-accent)]" data-testid="blend-weight" />
                  <span className="w-12 tabular-nums" data-testid="blend-share">{Math.round((s.weight / total) * 100)}%</span>
                </label>
                {sources.length > 2 && <button className="text-xs underline underline-offset-4" onClick={() => setRows(sources.filter((_, k) => k !== i))}>Remove</button>}
              </div>
            ))}
            {sources.length < 3 && ready.length > sources.length && (
              <button className="justify-self-start text-sm underline underline-offset-4" onClick={() => setRows([...sources, { id: ready.find((t) => !sources.some((s) => s.id === t.id))!.id, weight: 50 }])} data-testid="blend-add-source">Add a third profile</button>
            )}
          </div>
          <div className="mt-6 flex flex-wrap items-end gap-4">
            <div className="grid gap-1.5"><Label htmlFor="blend-name">Name of the new profile</Label><Input id="blend-name" className="w-64" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="For example: Studio and client" data-testid="blend-name" /></div>
            <div className="grid gap-1.5"><Label htmlFor="blend-kind">Kind</Label>
              <Select id="blend-kind" className="h-9" value={kind} onChange={(e) => setKind(e.target.value as TrackKind)} data-testid="blend-kind">{TRACK_KINDS.map((k) => <option key={k} value={k}>{TRACK_KIND_LABEL[k]}{k === "personal" ? " (only you can see it)" : ""}</option>)}</Select>
            </div>
            <Button onClick={create} loading={busy} disabled={!name.trim() || !distinct} data-testid="blend-create">Create the blend</Button>
          </div>
          {!distinct && <p className="mt-2 text-sm text-danger" role="alert">Each profile can be used once.</p>}
        </>
      )}
      {done && (
        <div className="mt-8 border-t border-border pt-6" data-testid="blend-result" aria-live="polite">
          <p className="font-serif text-[22px] leading-snug">{done.track.name} is ready: {done.blend.rules.length} rules from {done.blend.sources.map((s) => `${s.name} (${Math.round(s.weight * 100)}%)`).join(" and ")}.</p>
          {done.blend.conflicts.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No rules contradicted each other.</p> : (
            <ul className="mt-3 grid gap-3 text-sm" data-testid="blend-conflicts">
              {done.blend.conflicts.map((c, i) => (
                <li key={i}>
                  <span className="eyebrow text-muted-foreground">{DIMENSION_LABEL[c.dimension]} conflict</span>
                  <p className="mt-1">Kept “{c.kept.text}” <span className="text-muted-foreground">from {c.kept.from}</span></p>
                  <p className="text-muted-foreground line-through decoration-danger/60">{c.dropped.text} <span className="no-underline">(from {c.dropped.from})</span></p>
                </li>
              ))}
            </ul>
          )}
          <Button asChild variant="outline" className="mt-5"><Link href={`/w/${ws.slug}/taste?track=${done.track.id}`} data-testid="blend-open">Open {done.track.name}</Link></Button>
        </div>
      )}
    </section>
  );
}
