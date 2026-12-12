"use client";
/** E8 and E9: a designer's taste beside a client's, by dimension, and the points to settle before production. */
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Label, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { useTasteTracks } from "@/components/taste/taste-picker";
import { DIMENSIONS, DIMENSION_LABEL, TRACK_KIND_LABEL } from "@/lib/taste/model";
import type { TrackComparison } from "@/lib/taste/insights";
import type { DisagreementPoint } from "@/lib/director/model";
import { DirectorNav } from "./director-nav";

export function DirectorCompareView() {
  const ws = useWorkspace();
  const params = useSearchParams();
  const tracks = useTasteTracks();
  const list = tracks.data?.tracks ?? [];
  const [a, setA] = useState(params.get("a") ?? "");
  const [b, setB] = useState(params.get("b") ?? "");
  // Sensible start: the default (or a personal) profile as the designer, the first client profile as the client.
  const designer = a || list.find((t) => t.is_default)?.id || list[0]?.id || "";
  const client = b || list.find((t) => t.kind === "client" && t.id !== designer)?.id || list.find((t) => t.id !== designer)?.id || "";
  const q = useQuery({
    queryKey: ["director-compare", ws.id, designer, client],
    queryFn: () => apiFetch<{ comparison: TrackComparison; points: DisagreementPoint[] }>(`/api/director/compare?workspace_id=${ws.id}&a=${designer}&b=${client}`),
    enabled: Boolean(designer && client && designer !== client),
  });
  const label = (t: (typeof list)[number]) => `${t.name} (${TRACK_KIND_LABEL[t.kind].toLowerCase()})`;
  return (
    <div className="p-8">
      <PageHeader title="Designer and client" description="Two taste profiles side by side, dimension by dimension, and the points to settle before anything is produced." />
      <DirectorNav current="compare" />
      {tracks.isLoading ? <Skeleton className="h-64" /> : tracks.error ? <ErrorState error={tracks.error} onRetry={() => tracks.refetch()} /> : list.length < 2 ? (
        <EmptyState icon={<Users className="size-8" />} title="One profile so far" description="Comparing needs two: yours and a client's. Create a client profile on the Brand page, teach it with the client's approved work, then come back."
          action={<Button asChild variant="outline"><Link href={`/w/${ws.slug}/taste`}>Go to the Brand page</Link></Button>} />
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-4">
            <div className="grid gap-1.5"><Label htmlFor="dc-a">Designer</Label>
              <Select id="dc-a" className="h-9 min-w-52" value={designer} onChange={(e) => setA(e.target.value)} data-testid="dc-designer">{list.map((t) => <option key={t.id} value={t.id}>{label(t)}</option>)}</Select></div>
            <div className="grid gap-1.5"><Label htmlFor="dc-b">Client</Label>
              <Select id="dc-b" className="h-9 min-w-52" value={client} onChange={(e) => setB(e.target.value)} data-testid="dc-client">{list.map((t) => <option key={t.id} value={t.id}>{label(t)}</option>)}</Select></div>
          </div>
          <div className="mt-10" aria-live="polite">
            {designer === client ? <p className="text-sm text-muted-foreground" data-testid="dc-same">Choose two different profiles.</p>
              : q.isLoading ? <Skeleton className="h-64" />
              : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
              : q.data && <Result c={q.data.comparison} points={q.data.points} />}
          </div>
        </>
      )}
    </div>
  );
}

function Column({ name, items, empty }: { name: string; items: string[]; empty: string }) {
  return (
    <div>
      <p className="eyebrow text-muted-foreground">{name}</p>
      {items.length ? <ul className="mt-1.5 grid gap-1.5 text-sm leading-relaxed">{items.map((x, i) => <li key={i}>{x}</li>)}</ul> : <p className="mt-1.5 text-sm text-muted-foreground">{empty}</p>}
    </div>
  );
}

function Result({ c, points }: { c: TrackComparison; points: DisagreementPoint[] }) {
  return (
    <div data-testid="dc-result">
      {c.enough && c.percent !== null ? (
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
          <p className="font-serif text-[72px] leading-none" data-testid="dc-percent">{c.percent}%</p>
          <p className="max-w-xl pb-2 text-sm leading-relaxed">{c.summary}</p>
        </div>
      ) : <p className="max-w-3xl font-serif text-[26px] leading-snug" data-testid="dc-not-enough">{c.summary}</p>}
      <p className="mt-2 text-xs text-muted-foreground" data-testid="dc-basis">Based on {c.basis.rulesA} rules and {c.basis.coloursA} colours in {c.a.name}, {c.basis.rulesB} rules and {c.basis.coloursB} colours in {c.b.name}. Rules and palettes only: no images are compared.</p>

      <section className="mt-10 max-w-4xl" aria-label="Decide first" data-testid="dc-points">
        <h2 className="font-serif text-[26px] leading-tight">Settle before production</h2>
        {points.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground" data-testid="dc-no-points">{c.enough ? `No rule of ${c.a.name} contradicts a rule of ${c.b.name}. That is not the same as agreement: look at what only one side has a view on, below.` : "Nothing to settle yet: one of the profiles has too few rules."}</p>
        ) : (
          <ol className="mt-4 grid gap-5">
            {points.map((p, i) => (
              <li key={i} className="text-sm leading-relaxed" data-testid="dc-point">
                <p className="eyebrow text-muted-foreground">{i + 1} · {DIMENSION_LABEL[p.dimension]}</p>
                <p className="mt-1 text-[15px] font-medium">{p.decide}</p>
                <p className="mt-1 text-muted-foreground">{c.a.name}: {p.designer}</p>
                <p className="text-muted-foreground">{c.b.name}: {p.client}</p>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="mt-12 grid gap-10" aria-label="Side by side">
        {DIMENSIONS.map((d) => {
          const x = c.dimensions[d];
          const left = [...x.agreements.map((p) => p.a), ...x.disagreements.map((p) => p.a), ...x.onlyA];
          const right = [...x.agreements.map((p) => p.b), ...x.disagreements.map((p) => p.b), ...x.onlyB];
          return (
            <div key={d} data-testid="dc-dimension" data-dimension={d}>
              <div className="flex items-baseline justify-between border-b border-border pb-1.5">
                <h3 className="font-serif text-[22px] leading-tight">{DIMENSION_LABEL[d]}</h3>
                <span className="text-sm tabular-nums text-muted-foreground">
                  {x.score === null ? "one side has no view" : `${Math.round(x.score * 100)}% alike`}
                  {x.disagreements.length > 0 && <span className="text-danger"> · {x.disagreements.length} contradiction{x.disagreements.length === 1 ? "" : "s"}</span>}
                </span>
              </div>
              <div className="mt-3 grid gap-6 md:grid-cols-2">
                <Column name={c.a.name} items={left} empty="No rules here." />
                <Column name={c.b.name} items={right} empty="No rules here." />
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
