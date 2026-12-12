"use client";
/**
 * A22 with the preference model, its held-out record, and ranked recommendations with their reasons (A15).
 * Everything shown is read from stored predictions and fitted weights; nothing is estimated in the browser.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Target } from "lucide-react";
import { Segmented } from "@/components/ui/choice";
import { EmptyState, ErrorState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import type { AccuracySummary } from "@/lib/taste/weights";
import type { RankedItem } from "@/lib/taste/rank";
import { TasteNav, TrackSelect, pct, useTrackParam } from "./taste-nav";
import { WhyThisFits } from "./why-fits";

interface Draft { id: string; thumb_url: string; caption: string | null }
interface PredictionRow {
  id: string; context: string; predicted_id: string; chosen_id: string | null; correct: boolean | null; confidence: number | null; model_version: string | null;
  profile_version: number | null; baseline_id: string | null; baseline_correct: boolean | null; created_at: string; reason: string | null; decided_by: string; drafts: Draft[];
}
interface ModelResponse {
  track: { id: string; name: string; kind: string };
  scope: "me" | "everyone";
  model: { label: string | null; train_pairs: number; holdout_pairs: number; holdout_correct: number; baseline_pairs: number; baseline_correct: number; learned: { feature: string; label: string; weight: number; direction: "toward" | "away" }[] } | null;
  evidence: { signals: number; comparisons: number; sets: number };
  versions: { version: number; train_pairs: number; holdout_pairs: number; holdout_correct: number; created_at: string }[];
  accuracy: AccuracySummary;
  predictions: PredictionRow[];
  rules: { min_train_pairs: number; half_life_days: number };
}
interface RecResponse { items: (RankedItem & { thumb_url: string; caption: string | null })[]; experimentation: number; model: string | null; pool: number; has_profile: boolean }

export function PredictionsView() {
  const ws = useWorkspace();
  const { qs, track } = useTrackParam();
  const [scope, setScope] = useState<"me" | "everyone">("me");
  const q = useQuery({ queryKey: ["taste-model", ws.id, track, scope], queryFn: () => apiFetch<ModelResponse>(`/api/taste/model?workspace_id=${ws.id}${qs}&scope=${scope}`) });
  const d = q.data;
  return (
    <div className="p-8">
      <PageHeader title="Predictions" description="Which draft Atelier expects you to pick, how often it has been right, and what it has learned from your choices." actions={<TrackSelect />} />
      <TasteNav current="predictions" />
      {q.isLoading ? (
        <div className="grid gap-6" aria-busy="true"><Skeleton className="h-28" /><Skeleton className="h-48" /></div>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : d && (
        <div className="grid gap-14">
          <section aria-label="Accuracy" className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <Accuracy a={d.accuracy} trackName={d.track.name} />
            <div data-testid="model-card">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="font-serif text-[26px] leading-tight">What it has learned</h2>
                <Segmented label="Whose picks" value={scope} onChange={setScope} testId="model-scope" options={[{ value: "me", label: "My picks" }, { value: "everyone", label: "Everyone's" }]} />
              </div>
              {d.model ? (
                <>
                  <ul className="mt-4 grid gap-2 text-sm" data-testid="model-learned">
                    {d.model.learned.length === 0 && <li className="text-muted-foreground">No preference is strong enough to name yet.</li>}
                    {d.model.learned.map((l) => (
                      <li key={l.feature} className="flex items-baseline justify-between gap-4 border-b border-border/60 pb-1.5">
                        <span>{l.direction === "toward" ? "Leans toward" : "Leans away from"} {l.label}</span>
                        <span className="font-mono text-xs tabular-nums text-muted-foreground">{l.weight > 0 ? "+" : "−"}{Math.abs(l.weight).toFixed(2)}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-3 text-xs leading-relaxed text-muted-foreground" data-testid="model-evidence">
                    {d.model.label}. Fitted on {d.model.train_pairs} comparisons from {d.evidence.sets} sets of drafts and {d.evidence.signals} signals; a choice counts half as much after {d.rules.half_life_days} days.{" "}
                    {d.model.holdout_pairs > 0
                      ? `${d.model.holdout_pairs} comparisons were held back and never used for fitting: it gets ${d.model.holdout_correct} of them right${d.model.baseline_pairs ? `, brand match alone ${d.model.baseline_correct} of ${d.model.baseline_pairs}` : ""}.`
                      : "No comparisons could be held back for testing yet."}
                  </p>
                </>
              ) : (
                <p className="mt-4 text-sm leading-relaxed" data-testid="model-not-enough">
                  Not enough picks yet. The model needs {d.rules.min_train_pairs} comparisons and has {d.evidence.comparisons}
                  {scope === "me" ? " from you on this profile" : ""}. Until then, the predicted pick is simply the draft closest to the profile.
                </p>
              )}
            </div>
          </section>

          <section aria-label="Recent predictions">
            <h2 className="font-serif text-[26px] leading-tight">Recent sets of drafts</h2>
            {d.predictions.length === 0 ? (
              <div className="mt-4"><EmptyState icon={<Target className="size-8" />} title="No predictions yet" description={`When you generate two or more drafts with ${d.track.name}, Atelier notes which one it expects you to pick, before you choose.`} action={<Link className="text-sm underline underline-offset-4" href={`/w/${ws.slug}/studio`}>Create some drafts</Link>} /></div>
            ) : (
              <ul className="mt-5 grid gap-8" data-testid="prediction-list">
                {d.predictions.map((p) => (
                  <li key={p.id} data-testid="prediction-row" data-correct={p.correct === null ? "pending" : String(p.correct)}>
                    <div className="flex flex-wrap gap-2">
                      {p.drafts.map((x) => {
                        const predicted = x.id === p.predicted_id;
                        const chosen = x.id === p.chosen_id;
                        return (
                          <figure key={x.id} className="relative w-28 sm:w-36" data-predicted={predicted || undefined} data-chosen={chosen || undefined}>
                            <img src={x.thumb_url} alt={x.caption ?? "Draft"} className={`aspect-square w-full rounded-md object-cover ${predicted ? "outline outline-1 outline-offset-2 outline-accent/70" : ""}`} />
                            <figcaption className="mt-1.5 min-h-4 text-[11px] uppercase tracking-[0.1em] text-muted-foreground">
                              {predicted && <span className="text-accent" data-testid="predicted-mark">Atelier&rsquo;s guess</span>}
                              {predicted && chosen && " · "}
                              {chosen && <span className="text-ink" data-testid="chosen-mark">Your pick</span>}
                            </figcaption>
                          </figure>
                        );
                      })}
                    </div>
                    <p className="mt-2 text-sm" data-testid="prediction-outcome">
                      {p.correct === null ? "Waiting for a pick." : p.correct ? "Right." : "Wrong."}{" "}
                      <span className="text-muted-foreground">
                        {p.decided_by === "brand_match" ? "Guessed from closeness to the profile (no pick history yet)." : p.decided_by === "claude" ? `Claude looked at the drafts. ${p.reason ?? ""}` : `${p.confidence !== null ? `${pct(p.confidence)} sure. ` : ""}${p.reason ?? ""}`}
                      </span>
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {formatDate(p.created_at)} · {p.model_version ?? "unknown model"}{p.profile_version ? ` · profile version ${p.profile_version}` : ""}
                      {p.baseline_correct !== null && p.decided_by !== "brand_match" ? ` · brand match alone would have been ${p.baseline_correct ? "right" : "wrong"}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <Recommendations trackId={d.track.id} trackName={d.track.name} />
        </div>
      )}
    </div>
  );
}

function Accuracy({ a, trackName }: { a: AccuracySummary; trackName: string }) {
  return (
    <div data-testid="heldout-accuracy">
      <h2 className="font-serif text-[26px] leading-tight">How often it was right</h2>
      {a.enough && a.rate !== null && a.interval ? (
        <>
          <p className="mt-3 font-serif text-[64px] leading-none" data-testid="heldout-figure">{pct(a.rate)}</p>
          <p className="mt-2 text-sm" data-testid="heldout-sentence">{a.sentence}.</p>
          <p className="mt-1 text-xs text-muted-foreground">95% interval {pct(a.interval.low)} to {pct(a.interval.high)}.{a.chance !== null ? ` Guessing at random would score about ${pct(a.chance)}.` : ""}</p>
        </>
      ) : (
        <>
          <p className="mt-3 text-sm" data-testid="heldout-sentence">{a.sentence}.</p>
          <p className="mt-1 text-xs text-muted-foreground">A percentage appears after 10 picks, so a lucky streak is not shown as skill.</p>
        </>
      )}
      <ul className="mt-4 grid gap-1.5 text-sm" data-testid="heldout-detail">
        <li>
          <span className="text-muted-foreground">Baseline. </span>
          {a.baseline ? `Brand match alone was right ${a.baseline.correct} of ${a.baseline.resolved} times on the same picks.` : "No baseline yet: it is recorded once the model, not brand match, makes the guess."}
        </li>
        <li data-testid="heldout-trend">
          <span className="text-muted-foreground">Over time. </span>
          {a.trend ? `First ${a.trend.earlier.resolved} picks: ${a.trend.earlier.correct} right. Latest ${a.trend.recent.resolved}: ${a.trend.recent.correct} right.` : "Shown after 20 picks, as the earlier half against the later half."}
        </li>
        {a.pending > 0 && <li><span className="text-muted-foreground">Waiting. </span>{a.pending} set{a.pending === 1 ? "" : "s"} of drafts with no pick yet.</li>}
      </ul>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
        Counted for {trackName} only, and only on picks the model had not seen: each guess is stored before you choose and never changed afterwards.
      </p>
    </div>
  );
}

function Recommendations({ trackId, trackName }: { trackId: string; trackName: string }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const key = ["taste-recommendations", ws.id, trackId];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<RecResponse>(`/api/taste/recommendations?workspace_id=${ws.id}&track_id=${trackId}&limit=8`), staleTime: 60_000 });
  const reported = useRef<string>("");
  // Being shown is a passive view (weight 0): it only lowers an image's rank for the next few days.
  useEffect(() => {
    const ids = q.data?.items.map((i) => i.id) ?? [];
    const sig = ids.join(",");
    if (!editor || !ids.length || reported.current === sig) return;
    reported.current = sig;
    void apiFetch("/api/taste/recommendations", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, track_id: trackId, action: "seen", asset_ids: ids }) }).catch(() => undefined);
  }, [q.data, editor, ws.id, trackId]);

  async function react(id: string, action: "dislike" | "like") {
    try {
      const r = await apiFetch<{ recorded: number; paused: boolean }>("/api/taste/recommendations", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, track_id: trackId, action, asset_ids: [id] }) });
      if (r.paused) toast.info("Learning is paused for this profile, so this was not recorded.");
      else toast.success(action === "dislike" ? "Noted. It will not be suggested again." : "Noted as a favourite.");
      reported.current = "";
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(e);
    }
  }
  return (
    <section aria-label="Recommendations" data-testid="recommendations">
      <h2 className="font-serif text-[26px] leading-tight">From your library, for {trackName}</h2>
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
        Ranked by closeness to the profile, what your picks say, what the profile rules out, how recently each was shown, and how varied the list is.
        {q.data && <> Experimentation is at {pct(q.data.experimentation)}. <Link className="underline underline-offset-4" href={`/w/${ws.slug}/taste/learning${trackId ? `?track=${trackId}` : ""}`}>Change it under Learning</Link>.</>}
      </p>
      {q.isLoading ? <Skeleton className="mt-5 h-40" /> : q.error ? <div className="mt-5"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : !q.data!.has_profile ? (
        <p className="mt-5 text-sm" data-testid="recommendations-empty">{trackName} has not learned anything yet, so there is nothing to rank against.</p>
      ) : q.data!.items.length === 0 ? (
        <p className="mt-5 text-sm" data-testid="recommendations-empty">Nothing to suggest: the library has no analysed images that are not already rejected.</p>
      ) : (
        <ul className="mt-6 grid grid-cols-2 gap-x-5 gap-y-8 md:grid-cols-3 xl:grid-cols-4" data-testid="recommendation-list">
          {q.data!.items.map((it) => (
            <li key={it.id} data-testid="recommendation" data-asset={it.id}>
              <img src={it.thumb_url} alt={it.caption ?? "Library image"} className="aspect-[4/5] w-full rounded-md object-cover" loading="lazy" />
              <p className="mt-2 text-sm leading-snug" data-testid="recommendation-why">{it.why.replace(/^./, (c) => c.toUpperCase())}.</p>
              <p className="mt-1 font-mono text-[11px] leading-relaxed text-muted-foreground" data-testid="recommendation-components">
                taste {pct(it.components.taste)} · picks {pct(it.components.attributes)} · new {pct(it.components.novelty)}
                {it.components.negative > 0 ? ` · against ${pct(it.components.negative)}` : ""}{it.components.diversity > 0.5 ? ` · similar to one above` : ""}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                <WhyThisFits assetId={it.id} trackId={trackId} thumbUrl={it.thumb_url} />
                {editor && <button className="text-xs underline underline-offset-4" onClick={() => react(it.id, "like")} data-testid="recommendation-like">More like this</button>}
                {editor && <button className="text-xs underline underline-offset-4" onClick={() => react(it.id, "dislike")} data-testid="recommendation-dislike">Not for me</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
