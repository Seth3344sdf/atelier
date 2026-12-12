"use client";
/**
 * What the workspace's own record shows: repetition in recent work (E15), why things were
 * rejected (E7), and what is moving in recent saves (E16). Every figure carries its sample size.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { DIMENSION_LABEL } from "@/lib/taste/model";
import { MIN_PATTERN_IMAGES, MIN_REJECTIONS, TREND, type PatternReport, type RejectionReport, type TrendReport } from "@/lib/director/analysis";
import { DirectorNav, SourceNote } from "./director-nav";

type Patterns = PatternReport & { thumbs: Record<string, string>; window: number };
type Rejections = RejectionReport & { source: "claude" | "local"; thumbs: Record<string, string>; track: { id: string; name: string }; existing_rules: string[] };
type Trends = TrendReport & { thumbs: Record<string, string>; open: { term: string; images: { id: string; title: string; thumbnail: string; page_url: string | null; creator: string | null; license: string }[]; error: string | null }[] };

function Thumbs({ ids, thumbs, max = 10 }: { ids: string[]; thumbs: Record<string, string>; max?: number }) {
  const shown = ids.filter((id) => thumbs[id]).slice(0, max);
  if (!shown.length) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      {shown.map((id) => <img key={id} src={thumbs[id]} alt="" className="size-14 rounded-sm object-cover" />)}
    </div>
  );
}

export function InsightsView() {
  const ws = useWorkspace();
  return (
    <div className="p-8">
      <PageHeader title="Patterns and rejections" description="Counted from this workspace's own images and decisions. Nothing here describes the wider market." />
      <DirectorNav current="insights" />
      <div className="grid max-w-5xl gap-16">
        <PatternsSection wsId={ws.id} slug={ws.slug} />
        <RejectionsSection />
        <TrendsSection />
      </div>
    </div>
  );
}

function PatternsSection({ wsId, slug }: { wsId: string; slug: string }) {
  const q = useQuery({ queryKey: ["director-patterns", wsId], queryFn: () => apiFetch<Patterns>(`/api/director/insights?workspace_id=${wsId}&kind=patterns`) });
  return (
    <section aria-label="Repetition" data-testid="patterns">
      <p className="eyebrow text-muted-foreground">Repetition · last {q.data?.window ?? 10} outputs and approvals</p>
      {q.isLoading ? <Skeleton className="mt-3 h-28" /> : q.error ? <div className="mt-3"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : q.data && (
        <>
          <h2 className="mt-2 font-serif text-[30px] leading-tight" data-testid="patterns-headline">{q.data.headline}</h2>
          {!q.data.enough ? (
            <p className="mt-2 text-sm text-muted-foreground" data-testid="patterns-not-enough">Patterns are counted from at least {MIN_PATTERN_IMAGES} generated images or approvals. Generate or approve a few more and this fills in.</p>
          ) : q.data.patterns.length === 0 ? (
            <p className="mt-2 text-sm text-muted-foreground">Your recent work varies. Nothing to break up.</p>
          ) : (
            <>
              {q.data.suggestion && <p className="mt-2 text-[15px]" data-testid="patterns-suggestion">One way to vary: {q.data.suggestion.toLowerCase()}. <Link className="underline" href={`/w/${slug}/director?q=${encodeURIComponent(q.data.suggestion)}`}>Start a brief from this</Link></p>}
              <ul className="mt-5 grid gap-5 sm:grid-cols-2">
                {q.data.patterns.slice(0, 4).map((p) => (
                  <li key={`${p.attribute}:${p.value}`} data-testid="pattern">
                    <p className="text-sm"><span className="font-medium tabular-nums">{p.count} of {p.of}</span> · {p.attribute === "key" ? `brightness: ${p.value}` : `${p.attribute}: ${p.value}`}</p>
                    <Thumbs ids={p.asset_ids} thumbs={q.data.thumbs} />
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-xs text-muted-foreground">Counted from the analysis of each image (placement, light, distance) and its measured palette (brightness, warmth, saturation). A quality counts as a pattern from 70% of the images.</p>
            </>
          )}
        </>
      )}
    </section>
  );
}

function RejectionsSection() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const q = useQuery({ queryKey: ["director-rejections", ws.id], queryFn: () => apiFetch<Rejections>(`/api/director/insights?workspace_id=${ws.id}&kind=rejections`), staleTime: 60_000 });
  async function addRule(dimension: string, text: string) {
    if (!q.data) return;
    setAdding(text);
    try {
      await apiFetch("/api/taste", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, track_id: q.data.track.id, rule: { op: "add", dimension, text } }) });
      setAdded((a) => [...a, text]);
      toast.success(`Added to ${q.data.track.name}`);
      void qc.invalidateQueries({ queryKey: ["taste"] });
    } catch (e) {
      toast.error(e);
    } finally {
      setAdding(null);
    }
  }
  const d = q.data;
  return (
    <section aria-label="Why things were rejected" data-testid="rejections">
      <p className="eyebrow text-muted-foreground">Rejections · from review decisions and ratings</p>
      {q.isLoading ? <Skeleton className="mt-3 h-28" /> : q.error ? <div className="mt-3"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : d && (
        <>
          <h2 className="mt-2 font-serif text-[30px] leading-tight" data-testid="rejections-headline">
            {d.total === 0 ? "Nothing has been rejected yet." : !d.enough ? `Not enough to group yet: ${d.with_reason} of ${d.total} rejection${d.total === 1 ? "" : "s"} came with a reason.` : `${d.total} rejection${d.total === 1 ? "" : "s"}, ${d.with_reason} with a reason.`}
          </h2>
          {!d.enough ? (
            <p className="mt-2 text-sm text-muted-foreground" data-testid="rejections-not-enough">Reasons are grouped from {MIN_REJECTIONS} upward. When a client or teammate rejects an image or asks for changes, ask them to say why: that is what this reads.</p>
          ) : (
            <>
              <ul className="mt-6 grid gap-8">
                {d.groups.map((g) => {
                  const has = g.suggested_rule && (added.includes(g.suggested_rule.text) || d.existing_rules.some((r) => r.trim().toLowerCase() === g.suggested_rule!.text.trim().toLowerCase()));
                  return (
                    <li key={g.key} className="grid gap-x-8 gap-y-3 md:grid-cols-[14rem_1fr]" data-testid="rejection-group">
                      <div>
                        <h3 className="font-serif text-[22px] leading-tight">{g.label}</h3>
                        <p className="text-sm tabular-nums text-muted-foreground">{g.count} of {d.with_reason}</p>
                      </div>
                      <div>
                        <ul className="grid gap-1.5 text-sm leading-relaxed">{g.examples.map((e) => <li key={e.entry_id} className="text-muted-foreground">“{e.reason}”</li>)}</ul>
                        <Thumbs ids={g.examples.map((e) => e.asset_id)} thumbs={d.thumbs} max={3} />
                        {g.suggested_rule && (
                          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm" data-testid="suggested-rule">
                            <span>Rule to add ({DIMENSION_LABEL[g.suggested_rule.dimension].toLowerCase()}): <span className="font-medium">{g.suggested_rule.text}</span></span>
                            {has ? <span className="text-success" data-testid="rule-added">In {d.track.name}</span> : canEdit(ws) && (
                              <Button size="sm" variant="outline" loading={adding === g.suggested_rule.text} onClick={() => addRule(g.suggested_rule!.dimension, g.suggested_rule!.text)} data-testid="add-rule">Add to {d.track.name}</Button>
                            )}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <SourceNote source={d.source} basic="grouped by keywords in the reasons, without Claude" />
                <span>A rule is suggested only when at least two reasons support it. Adding one makes a new version of the profile.</span>
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}

function TrendsSection() {
  const ws = useWorkspace();
  const q = useQuery({ queryKey: ["director-trends", ws.id], queryFn: () => apiFetch<Trends>(`/api/director/insights?workspace_id=${ws.id}&kind=trends`), staleTime: 300_000 });
  const d = q.data;
  return (
    <section aria-label="What is moving" data-testid="trends">
      <p className="eyebrow text-muted-foreground">What is moving · your saves of the last {TREND.recentDays} days against the months before</p>
      {q.isLoading ? <Skeleton className="mt-3 h-28" /> : q.error ? <div className="mt-3"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : d && (
        <>
          <h2 className="mt-2 font-serif text-[30px] leading-tight" data-testid="trends-headline">
            {!d.enough ? "Not enough saves to see a movement yet." : d.rising.length === 0 ? "Nothing is clearly moving." : `You are saving more ${d.rising.slice(0, 3).map((r) => r.term).join(", ")}.`}
          </h2>
          {(!d.enough || d.rising.length === 0) && <p className="mt-2 text-sm text-muted-foreground" data-testid="trends-note">{d.note}</p>}
          {d.rising.length > 0 && (
            <ul className="mt-5 grid gap-5 sm:grid-cols-2">
              {d.rising.map((r) => (
                <li key={r.term} data-testid="rising-term">
                  <p className="text-sm"><span className="font-medium">{r.term}</span> · <span className="tabular-nums">{r.recent} of your last {r.recent_n} saves</span>, <span className="tabular-nums text-muted-foreground">{r.before} of the {r.before_n} before</span></p>
                  <Thumbs ids={r.asset_ids} thumbs={d.thumbs} max={3} />
                  <Link className="mt-2 inline-block text-sm underline" href={`/w/${ws.slug}/director?q=${encodeURIComponent(`A direction that leans into ${r.term}`)}`}>Start a brief from this</Link>
                </li>
              ))}
            </ul>
          )}
          {d.open.map((o) => (
            <div key={o.term} className="mt-8" data-testid="open-stock">
              <p className="text-sm">Openly licensed images for “{o.term}” <span className="text-muted-foreground">from Openverse (CC0 and public domain)</span></p>
              {o.error ? <p className="mt-1 text-sm text-warning" data-testid="open-stock-error">{o.error}. Your own saves above are unaffected.</p> : o.images.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">Openverse has nothing openly licensed for this term.</p> : (
                <div className="mt-2 flex flex-wrap gap-2">
                  {o.images.map((im) => (
                    <a key={im.id} href={im.page_url ?? "#"} target="_blank" rel="noreferrer noopener" title={`${im.title}${im.creator ? ` by ${im.creator}` : ""} (${im.license.toUpperCase()})`}>
                      <img src={im.thumbnail} alt={im.title} className="h-28 w-28 rounded-sm object-cover" loading="lazy" referrerPolicy="no-referrer" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          ))}
          <p className="mt-5 text-xs text-muted-foreground" data-testid="trends-scope">This reads only what this workspace saved and uploaded, and searches Openverse for openly licensed images. It makes no claim about trends outside your own library. To keep an Openverse image, save it from Stock search so its licence is stored.</p>
        </>
      )}
    </section>
  );
}
