"use client";
/**
 * The director on a campaign: "Review as a set" (E4), "What might be rejected" (E6), the concept
 * a direction left on the campaign (E17) and its strategy documents (E14).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorState, Label, Select } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { useTasteTracks } from "@/components/taste/taste-picker";
import { MIN_SET_IMAGES, RISK_MIN, SET_DIMENSION_LABEL, type SetDimension, type SetReview } from "@/lib/director/analysis";
import type { Concept } from "@/lib/director/documents";
import { SourceNote } from "./director-nav";

interface SetReviewResult { id: string | null; source: "claude" | "local"; review: SetReview; asset_ids: string[]; thumbs: Record<string, string>; created_at: string }

function Thumb({ url, className }: { url: string | undefined; className?: string }) {
  return url ? <img src={url} alt="" className={cn("size-16 shrink-0 rounded-sm object-cover", className)} /> : <span className={cn("size-16 shrink-0 rounded-sm bg-muted", className)} />;
}

/** E4: which images break the set, and what to change. */
export function SetReviewPanel({ campaignId, assetIds, editor }: { campaignId: string; assetIds: string[]; editor: boolean }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const last = useQuery({ queryKey: ["set-review", campaignId], queryFn: () => apiFetch<{ review: SetReviewResult | null }>(`/api/director/set-review?workspace_id=${ws.id}&campaign_id=${campaignId}`) });
  const r = last.data?.review ?? null;
  async function run() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<SetReviewResult>("/api/director/set-review", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, campaign_id: campaignId, asset_ids: assetIds.slice(0, 12) }) });
      qc.setQueryData(["set-review", campaignId], { review: res });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  const stale = r && (r.asset_ids.length !== Math.min(assetIds.length, 12) || r.asset_ids.some((id) => !assetIds.includes(id)));
  const flagged = r ? [...new Set(r.review.findings.map((f) => f.asset_id))] : [];
  return (
    <section className="mb-10" aria-label="Review as a set" data-testid="set-review">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-[22px] leading-tight">Review as a set</h2>
          <p className="text-sm text-muted-foreground">Finds the images that break the set on palette, light, crop or finish, and says what to change. {assetIds.length > 12 ? "Looks at the first 12." : ""} No credits.</p>
        </div>
        {editor && <Button variant="outline" onClick={run} loading={busy} disabled={assetIds.length < MIN_SET_IMAGES} title={assetIds.length < MIN_SET_IMAGES ? `Needs at least ${MIN_SET_IMAGES} images` : undefined} data-testid="set-review-run">{r ? "Review again" : "Review as a set"}</Button>}
      </div>
      {assetIds.length < MIN_SET_IMAGES && <p className="mt-3 text-sm text-muted-foreground" data-testid="set-review-too-few">A set needs at least {MIN_SET_IMAGES} images before one can be called the odd one out. Pick {MIN_SET_IMAGES - assetIds.length} more favourite{MIN_SET_IMAGES - assetIds.length === 1 ? "" : "s"}.</p>}
      {error != null && <div className="mt-3"><ErrorState title="The set could not be reviewed" error={error} onRetry={run} /></div>}
      {last.error != null && <div className="mt-3"><ErrorState error={last.error} onRetry={() => last.refetch()} /></div>}
      {r && (
        <div className="mt-5" data-testid="set-review-result" data-source={r.source} aria-live="polite">
          <p className="text-[15px]" data-testid="set-review-summary">{r.review.summary}</p>
          {flagged.length > 0 && (
            <ul className="mt-4 grid gap-4">
              {flagged.map((id) => (
                <li key={id} className="flex gap-4" data-testid="set-finding">
                  <Thumb url={r.thumbs[id]} className="size-20" />
                  <ul className="grid content-start gap-2 text-sm leading-relaxed">
                    {r.review.findings.filter((f) => f.asset_id === id).map((f, i) => (
                      <li key={i}><span className="eyebrow mr-2 text-warning">{SET_DIMENSION_LABEL[f.dimension as SetDimension] ?? f.dimension}</span>{f.text} <span className="text-muted-foreground">{f.change}</span></li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <SourceNote source={r.source} basic="measured from palettes and image fingerprints, without Claude looking at the images" />
            <span>{r.review.images} images · judged on {r.review.measured.map((m) => SET_DIMENSION_LABEL[m].toLowerCase()).join(", ") || "nothing (not analysed yet)"}{stale ? " · the favourites have changed since this review" : ""}</span>
          </p>
        </div>
      )}
    </section>
  );
}

interface Flag { id: string; asset_id: string; risk: "low" | "medium" | "high" | null; reason: string; evidence: { decisions: number; rejections: number; approvals: number; neighbours: number; neighbours_rejected: number; client_rules: number; client_fit: number | null; common_reason: string | null }; outcome: "approved" | "changes_requested" | "rejected" | null; created_at: string }
interface RiskList { flags: Flag[]; record: { flagged: number; flagged_objected: number; clear: number; clear_objected: number }; thumbs: Record<string, string> }
const RISK_LABEL = { high: "Likely to be rejected", medium: "May be rejected", low: "No sign of a rejection" } as const;
const OUTCOME_LABEL = { approved: "Then approved", changes_requested: "Then sent back for changes", rejected: "Then rejected" } as const;

/** E6: a risk flag per image before the set goes to review, with the counts behind it and what happened afterwards. */
export function RiskPanel({ campaignId, assetIds, editor }: { campaignId: string; assetIds: string[]; editor: boolean }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const tracks = useTasteTracks();
  const clients = (tracks.data?.tracks ?? []).filter((t) => t.kind === "client");
  const [clientId, setClientId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [inspect, setInspect] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["director-risk", campaignId], queryFn: () => apiFetch<RiskList>(`/api/director/risk?workspace_id=${ws.id}&campaign_id=${campaignId}`) });
  const chosen = clientId || clients[0]?.id || "";
  async function run() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/api/director/risk", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, campaign_id: campaignId, asset_ids: assetIds.slice(0, 24), client_track_id: chosen || null }) });
      await qc.invalidateQueries({ queryKey: ["director-risk", campaignId] });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  const flags = (q.data?.flags ?? []).filter((f) => assetIds.includes(f.asset_id));
  const rec = q.data?.record;
  const lowData = flags.length > 0 && flags.every((f) => f.risk === null);
  return (
    <section className="mb-10" aria-label="What the client may reject" data-testid="risk-panel">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-[22px] leading-tight">What the client may reject</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">A flag per favourite before you send them for review, from past approvals and rejections{clients.length ? " and the client's taste profile" : ""}. Each flag shows the counts it rests on. No credits.</p>
        </div>
        {editor && (
          <div className="flex flex-wrap items-end gap-3">
            {clients.length > 0 && (
              <div className="grid gap-1"><Label htmlFor="risk-client">Client profile</Label>
                <Select id="risk-client" className="h-9 min-w-44" value={chosen} onChange={(e) => setClientId(e.target.value)} data-testid="risk-client">{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></div>
            )}
            <Button variant="outline" onClick={run} loading={busy} disabled={assetIds.length === 0} title={assetIds.length === 0 ? "Pick favourites first" : undefined} data-testid="risk-run">{flags.length ? "Check again" : "Check the favourites"}</Button>
          </div>
        )}
      </div>
      {error != null && <div className="mt-3"><ErrorState title="The check could not run" error={error} onRetry={run} /></div>}
      {q.error != null && <div className="mt-3"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>}
      {assetIds.length === 0 && <p className="mt-3 text-sm text-muted-foreground">Pick favourites first: the check runs on the images you plan to send.</p>}
      {lowData && (
        <p className="mt-4 text-[15px]" data-testid="risk-low-data">Not enough history to predict anything yet. {flags[0]!.reason} Flags appear once there are {RISK_MIN.decisions} recorded decisions including {RISK_MIN.rejections} rejections, or a client profile with {RISK_MIN.client_rules} rules.</p>
      )}
      {flags.length > 0 && !lowData && (
        <ul className="mt-5 grid gap-4" data-testid="risk-flags" aria-live="polite">
          {[...flags].sort((a, b) => ["high", "medium", "low", null].indexOf(a.risk) - ["high", "medium", "low", null].indexOf(b.risk)).map((f) => (
            <li key={f.id} className="flex gap-4" data-testid="risk-flag" data-risk={f.risk ?? "none"}>
              <Thumb url={q.data!.thumbs[f.asset_id]} />
              <div className="min-w-0 text-sm leading-relaxed">
                <p className={cn("font-medium", f.risk === "high" ? "text-danger" : f.risk === "medium" ? "text-warning" : "")}>{f.risk ? RISK_LABEL[f.risk] : "Not enough history"}</p>
                <p className="text-muted-foreground">{f.reason}</p>
                <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
                  <button type="button" className="underline underline-offset-2" aria-expanded={inspect === f.id} onClick={() => setInspect(inspect === f.id ? null : f.id)} data-testid="risk-inspect">{inspect === f.id ? "Hide the evidence" : "Show the evidence"}</button>
                  <span className={cn(f.outcome ? (f.outcome === "approved" ? "text-success" : "text-danger") : "text-muted-foreground")} data-testid="risk-outcome">{f.outcome ? OUTCOME_LABEL[f.outcome] : "No decision recorded yet"}</span>
                </p>
                {inspect === f.id && (
                  <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs text-muted-foreground" data-testid="risk-evidence">
                    <dt>Past decisions counted</dt><dd className="tabular-nums">{f.evidence.decisions} ({f.evidence.approvals} approved, {f.evidence.rejections} rejected)</dd>
                    <dt>Most similar past images</dt><dd className="tabular-nums">{f.evidence.neighbours ? `${f.evidence.neighbours_rejected} of ${f.evidence.neighbours} were rejected` : "not compared (too little history)"}</dd>
                    <dt>Client profile</dt><dd className="tabular-nums">{f.evidence.client_fit === null ? (f.evidence.client_rules ? `${f.evidence.client_rules} rules, too few to score` : "none used") : `${f.evidence.client_fit}% fit over ${f.evidence.client_rules} rules`}</dd>
                    {f.evidence.common_reason && <><dt>A reason given before</dt><dd>“{f.evidence.common_reason}”</dd></>}
                  </dl>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {rec && (rec.flagged + rec.clear > 0) && (
        <p className="mt-4 text-xs text-muted-foreground" data-testid="risk-record">
          How these flags have held up in this workspace: {rec.flagged_objected} of {rec.flagged} flagged image{rec.flagged === 1 ? " was" : "s were"} then rejected or sent back; so {rec.clear === 1 ? "was" : "were"} {rec.clear_objected} of {rec.clear} unflagged.
        </p>
      )}
    </section>
  );
}

/** E17 and E14: what a direction left on this campaign. `headline` is the copy line chosen for the export overlay. */
export function ConceptPanel({ campaignId, concept, headline, onHeadline, editor }: {
  campaignId: string;
  concept: (Partial<Concept> & { direction_name?: string; brief_id?: string; source?: "claude" | "local" }) | null;
  headline: string | null;
  onHeadline: (line: string | null) => void;
  editor: boolean;
}) {
  const ws = useWorkspace();
  const docs = useQuery({ queryKey: ["director-docs", campaignId], queryFn: () => apiFetch<{ documents: { id: string; kind: string; title: string; created_at: string }[] }>(`/api/director/documents?workspace_id=${ws.id}&campaign_id=${campaignId}&kind=strategy`) });
  const strategies = docs.data?.documents ?? [];
  if (!concept && strategies.length === 0) return null;
  return (
    <section className="mb-10 grid gap-8" aria-label="From the director" data-testid="concept-panel">
      {strategies.length > 0 && (
        <p className="text-sm" data-testid="campaign-strategies">
          Creative strategy: {strategies.map((s, i) => <span key={s.id}>{i > 0 && ", "}<Link className="underline" href={`/w/${ws.slug}/director/documents/${s.id}`} data-testid="campaign-strategy-link">{s.title}</Link></span>)}
        </p>
      )}
      {concept && (
        <div>
          <h2 className="font-serif text-[22px] leading-tight">Concept{concept.direction_name ? `: ${concept.direction_name}` : ""}</h2>
          <p className="text-sm text-muted-foreground">
            From the director{concept.brief_id && <> (<Link className="underline" href={`/w/${ws.slug}/director?brief=${concept.brief_id}`}>open the brief</Link>)</>}. {concept.source === "local" ? "Copy lines and storyboard are a basic version, assembled without Claude." : ""}
          </p>
          <div className="mt-5 grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,20rem)_1fr]">
            {(concept.copy_lines?.length ?? 0) > 0 && (
              <fieldset data-testid="copy-lines">
                <legend className="eyebrow text-muted-foreground">Copy lines · set as real type at export</legend>
                <div className="mt-2 grid gap-2">
                  {concept.copy_lines!.map((line) => (
                    <label key={line} className="flex items-start gap-2.5 text-[15px]">
                      <input type="radio" name="copy-line" className="mt-1.5" checked={headline === line} onChange={() => onHeadline(line)} disabled={!editor} data-testid="copy-line" /> <span className="font-serif text-[20px] leading-snug">{line}</span>
                    </label>
                  ))}
                  <label className="flex items-center gap-2.5 text-sm text-muted-foreground"><input type="radio" name="copy-line" checked={headline === null} onChange={() => onHeadline(null)} disabled={!editor} /> No headline on the exports</label>
                </div>
                <p className="mt-2 text-xs text-muted-foreground" data-testid="copy-line-note">{headline ? "“Expand & export ZIP” below will set this line over every file, in the brand typeface." : "Choose a line to set it over the exported files."}</p>
              </fieldset>
            )}
            {(concept.storyboard?.length ?? 0) > 0 && (
              <div data-testid="storyboard">
                <p className="eyebrow text-muted-foreground">Storyboard for a short video · {concept.storyboard!.reduce((n, f) => n + f.seconds, 0)} seconds</p>
                <ol className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
                  {concept.storyboard!.map((f) => (
                    <li key={f.frame} className="border-t border-border pt-2 text-sm leading-relaxed" data-testid="storyboard-frame">
                      <p className="eyebrow text-muted-foreground">Frame {f.frame} · {f.seconds}s</p>
                      <p className="mt-1">{f.shot}</p>
                      <p className="text-muted-foreground">{f.motion}</p>
                    </li>
                  ))}
                </ol>
                <p className="mt-2 text-xs text-muted-foreground">A plan in words. No video is generated here.</p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
