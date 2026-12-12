"use client";
/** A photoshoot brief (E12) or a campaign's creative strategy (E14), laid out to print on paper or to PDF. */
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, Skeleton } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import type { ShootBrief, Strategy } from "@/lib/director/documents";
import { SourceNote } from "./director-nav";

interface Doc {
  id: string;
  kind: "shoot_brief" | "strategy" | "set_review";
  title: string;
  source: "claude" | "local";
  content: (ShootBrief | Strategy) & { direction_name?: string; profile?: string; brief?: string };
  created_at: string;
  campaign: { id: string; name: string } | null;
  references: { id: string; url: string; thumb_url: string; caption: string | null }[];
}

const PRINT_CSS = `@media print {
  body * { visibility: hidden; }
  #director-document, #director-document * { visibility: visible; }
  #director-document { position: absolute; inset: 0 auto auto 0; width: 100%; padding: 14mm; background: #fff; color: #111; }
  #director-document .no-print { display: none; }
  #director-document .muted { color: #555; }
  #director-document section { break-inside: avoid; }
  @page { margin: 0; }
}`;

function List({ title, items, testid }: { title: string; items: string[]; testid?: string }) {
  if (!items.length) return null;
  return (
    <section data-testid={testid}>
      <h2 className="border-b border-border pb-1.5 font-serif text-[22px] leading-tight">{title}</h2>
      <ul className="mt-3 grid gap-1.5 text-sm leading-relaxed">{items.map((x, i) => <li key={i} className="flex gap-2.5"><span aria-hidden className="muted text-muted-foreground">·</span><span>{x}</span></li>)}</ul>
    </section>
  );
}

export function DocumentView({ id }: { id: string }) {
  const ws = useWorkspace();
  const q = useQuery({ queryKey: ["director-document", id], queryFn: () => apiFetch<Doc>(`/api/director/documents/${id}`) });
  if (q.isLoading) return <div className="p-8"><Skeleton className="mb-6 h-10 w-96" /><Skeleton className="h-96" /></div>;
  if (q.error || !q.data) return <div className="p-8"><ErrorState title="This document could not be opened" error={q.error} onRetry={() => q.refetch()} /></div>;
  const d = q.data;
  const date = new Date(d.created_at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
  return (
    <div className="p-8">
      <style>{PRINT_CSS}</style>
      <div id="director-document" className="mx-auto max-w-4xl" data-testid="director-document" data-kind={d.kind} data-source={d.source}>
        <div className="no-print mb-8 flex flex-wrap items-center justify-between gap-3">
          <Link href={`/w/${ws.slug}/director`} className="text-sm text-muted-foreground underline">Director</Link>
          <div className="flex items-center gap-4">
            <SourceNote source={d.source} basic="assembled from the direction, without Claude" />
            <Button onClick={() => window.print()} data-testid="print-document"><Printer /> Print or save as PDF</Button>
          </div>
        </div>
        <p className="eyebrow muted text-muted-foreground">{d.kind === "shoot_brief" ? "Photoshoot brief" : "Creative strategy"} · {ws.name} · {date}</p>
        <h1 className="mt-2 font-serif text-[40px] leading-[1.08]" data-testid="document-title">{d.title}</h1>
        {d.campaign && <p className="mt-1 text-sm">For the campaign <Link className="underline" href={`/w/${ws.slug}/campaigns/${d.campaign.id}`} data-testid="document-campaign">{d.campaign.name}</Link></p>}
        {d.content.direction_name && <p className="muted mt-1 text-sm text-muted-foreground">From the direction “{d.content.direction_name}”{d.content.profile ? `, judged against ${d.content.profile}` : ""}.</p>}
        <div className="mt-8 grid gap-9">
          {d.kind === "shoot_brief" ? <ShootBriefBody c={d.content as ShootBrief} references={d.references} /> : <StrategyBody c={d.content as Strategy} />}
        </div>
      </div>
    </div>
  );
}

function ShootBriefBody({ c, references }: { c: ShootBrief; references: Doc["references"] }) {
  return (
    <>
      <section className="grid gap-5 md:grid-cols-2">
        <div><h2 className="eyebrow muted text-muted-foreground">Objective</h2><p className="mt-1.5 text-[15px] leading-relaxed" data-testid="doc-objective">{c.objective}</p></div>
        <div><h2 className="eyebrow muted text-muted-foreground">The idea</h2><p className="mt-1.5 text-[15px] leading-relaxed">{c.idea}</p></div>
      </section>
      <section data-testid="doc-shots">
        <h2 className="border-b border-border pb-1.5 font-serif text-[22px] leading-tight">Shot list</h2>
        <table className="mt-3 w-full text-left text-[13px] leading-snug">
          <thead><tr className="muted text-muted-foreground"><th className="w-8 py-1.5 pr-3 font-normal">#</th><th className="py-1.5 pr-4 font-normal">Shot</th><th className="py-1.5 pr-4 font-normal">Lens and aperture</th><th className="py-1.5 pr-4 font-normal">Light</th><th className="py-1.5 font-normal">Styling</th></tr></thead>
          <tbody>
            {c.shot_list.map((s, i) => (
              <tr key={i} className="border-t border-border align-top" data-testid="doc-shot">
                <td className="py-2.5 pr-3 tabular-nums">{i + 1}</td>
                <td className="py-2.5 pr-4"><span className="font-medium">{s.title}</span><br />{s.description}</td>
                <td className="py-2.5 pr-4">{s.lens}<br />{s.aperture}</td>
                <td className="py-2.5 pr-4">{s.light_setup}<br /><span className="muted text-muted-foreground">{s.time_of_day}</span></td>
                <td className="py-2.5">{s.styling}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted mt-2 text-xs text-muted-foreground">Lens, aperture and light are starting points to adjust on set.</p>
      </section>
      <div className="grid gap-9 md:grid-cols-2">
        <List title="Set and props" items={c.set_and_props} testid="doc-set" />
        <List title="Light" items={c.light} testid="doc-light" />
        <List title="Wardrobe and styling" items={c.styling} testid="doc-styling" />
        <List title="Keep out of frame" items={c.avoid} testid="doc-avoid" />
      </div>
      <section data-testid="doc-references">
        <h2 className="border-b border-border pb-1.5 font-serif text-[22px] leading-tight">References</h2>
        {references.length === 0 ? (
          <p className="muted mt-3 text-sm text-muted-foreground">No reference images to show. Only images this workspace owns, or openly licensed ones, are printed here; images saved from other sites stay private.</p>
        ) : (
          <>
            <div className="mt-3 grid grid-cols-3 gap-3 sm:grid-cols-4">
              {references.map((r) => <img key={r.id} src={r.thumb_url} alt={r.caption ?? "Reference image"} className="aspect-[4/5] w-full rounded-sm object-cover" data-testid="doc-reference" />)}
            </div>
            <p className="muted mt-2 text-xs text-muted-foreground">Images this workspace owns or that are openly licensed. Images saved from other sites are never included.</p>
          </>
        )}
      </section>
      <List title="Deliverables" items={c.deliverables} testid="doc-deliverables" />
    </>
  );
}

function StrategyBody({ c }: { c: Strategy }) {
  return (
    <>
      <section className="grid gap-6 md:grid-cols-3">
        <div><h2 className="eyebrow muted text-muted-foreground">Objective</h2><p className="mt-1.5 text-[15px] leading-relaxed" data-testid="doc-objective">{c.objective}</p></div>
        <div><h2 className="eyebrow muted text-muted-foreground">Audience</h2><p className="mt-1.5 text-[15px] leading-relaxed" data-testid="doc-audience">{c.audience}</p></div>
        <div><h2 className="eyebrow muted text-muted-foreground">The idea</h2><p className="mt-1.5 text-[15px] leading-relaxed">{c.idea}</p></div>
      </section>
      <section data-testid="doc-pillars">
        <h2 className="border-b border-border pb-1.5 font-serif text-[22px] leading-tight">Visual pillars</h2>
        <ol className="mt-4 grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {c.visual_pillars.map((p, i) => (
            <li key={i} data-testid="doc-pillar">
              <h3 className="font-serif text-[20px] leading-tight">{p.title}</h3>
              <p className="mt-1 text-sm leading-relaxed">{p.text}</p>
              {p.rule && <p className="muted mt-0.5 text-xs text-muted-foreground">From the rule: “{p.rule}”</p>}
            </li>
          ))}
        </ol>
      </section>
      <div className="grid gap-9 md:grid-cols-2">
        <List title="Formats" items={c.formats} testid="doc-formats" />
        <section data-testid="doc-success">
          <h2 className="border-b border-border pb-1.5 font-serif text-[22px] leading-tight">How success is judged</h2>
          <ul className="mt-3 grid gap-1.5 text-sm leading-relaxed">{c.success.map((x, i) => <li key={i} className="flex gap-2.5"><span aria-hidden className="muted text-muted-foreground">·</span><span>{x}</span></li>)}</ul>
          <p className="muted mt-2 text-xs text-muted-foreground">These are proposals to agree with the client, not measurements.</p>
        </section>
      </div>
    </>
  );
}
