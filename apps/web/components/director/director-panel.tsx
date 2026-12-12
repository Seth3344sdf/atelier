"use client";
/**
 * The director as a panel that knows where it was opened: a board, a campaign, an image, with the
 * taste profile and the client profiles of the workspace. Mount `<DirectorButton />` anywhere
 * inside the workspace shell:
 *
 *   <DirectorButton campaignId={id} />      on a campaign
 *   <DirectorButton boardId={boardId} />    on a board
 *   <DirectorButton assetId={asset.id} />   on an image (adds why it fits the profile)
 *   <DirectorButton />                      anywhere else
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Compass } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorState, Label, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { KIND_LABEL, type BriefView } from "@/lib/director/model";
import type { DirectorContext } from "@/lib/director/insights";

export interface DirectorPlace { boardId?: string; campaignId?: string; assetId?: string; trackId?: string }

export function DirectorButton({ label = "Ask the director", size = "sm", ...place }: DirectorPlace & { label?: string; size?: "sm" | "default" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size={size} onClick={() => setOpen(true)} data-testid="director-open"><Compass /> {label}</Button>
      <Dialog open={open} onOpenChange={setOpen}>{open && <DirectorPanel {...place} />}</Dialog>
    </>
  );
}

const PLACE_WORD = { board: "Board", campaign: "Campaign", image: "Image", workspace: "Workspace" } as const;

function DirectorPanel({ boardId, campaignId, assetId, trackId }: DirectorPlace) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const qs = [`workspace_id=${ws.id}`, boardId && `board_id=${boardId}`, campaignId && `campaign_id=${campaignId}`, assetId && `asset_id=${assetId}`, trackId && `track_id=${trackId}`].filter(Boolean).join("&");
  const ctx = useQuery({ queryKey: ["director-context", qs], queryFn: () => apiFetch<DirectorContext>(`/api/director/context?${qs}`) });
  const [text, setText] = useState("");
  const [clientId, setClientId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<BriefView | null>(null);
  useEffect(() => {
    if (ctx.data && !text) setText(ctx.data.starter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.data]);
  const c = ctx.data;
  const link = `/w/${ws.slug}/director`;
  async function ask() {
    if (!c || text.trim().length < 5) return;
    setBusy(true);
    setError(null);
    try {
      const context = { ...(boardId ? { board_id: boardId } : {}), ...(campaignId ? { campaign_id: campaignId } : {}), ...(assetId ? { asset_id: assetId } : {}) };
      const created = await apiFetch<BriefView>("/api/director/briefs", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, brief: text.trim(), track_id: c.profile.id, client_track_id: clientId || null, context }) });
      qc.setQueryData(["director-brief", created.id], created);
      void qc.invalidateQueries({ queryKey: ["director-briefs", ws.id] });
      void qc.invalidateQueries({ queryKey: ["director-context", qs] });
      setResult(created);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <DialogContent title="The director" description="Judgement in words, from this workspace's taste. No credits." wide>
      {ctx.isLoading ? <Skeleton className="h-48" /> : ctx.error || !c ? <ErrorState error={ctx.error} onRetry={() => ctx.refetch()} /> : (
        <div className="grid gap-6" data-testid="director-panel">
          <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-sm" data-testid="director-context">
            <dt className="text-muted-foreground">Looking at</dt>
            <dd data-testid="context-place" data-kind={c.place.kind}>{PLACE_WORD[c.place.kind]}: <span className="font-medium">{c.place.name}</span> <span className="text-muted-foreground">· {c.place.detail}</span></dd>
            <dt className="text-muted-foreground">Taste</dt>
            <dd data-testid="context-profile">{c.profile.name} <span className="text-muted-foreground">· {c.profile.learned ? `${c.profile.rules} rule${c.profile.rules === 1 ? "" : "s"}, ${c.profile.colours} colour${c.profile.colours === 1 ? "" : "s"}` : "has not learned anything yet, so nothing will be scored"}</span></dd>
            <dt className="text-muted-foreground">Clients</dt>
            <dd data-testid="context-clients">{c.clients.length ? c.clients.map((x) => x.name).join(", ") : <span className="text-muted-foreground">No client profiles in this workspace</span>}</dd>
          </dl>

          {c.image_fit && (
            <div data-testid="context-image-fit">
              <p className="eyebrow text-muted-foreground">This image against {c.profile.name}{c.image_fit.score !== null ? ` · ${c.image_fit.score}%` : ""}</p>
              {c.image_fit.reasons.length ? <ul className="mt-1.5 grid gap-1 text-sm leading-relaxed">{c.image_fit.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : <p className="mt-1.5 text-sm text-muted-foreground">Not enough in the profile to say why it fits.</p>}
              {c.image_fit.caution && <p className="mt-1 text-sm text-warning">{c.image_fit.caution}</p>}
            </div>
          )}

          {result ? (
            <div data-testid="panel-result" aria-live="polite">
              <p className="eyebrow text-muted-foreground">Three directions for “{result.brief.slice(0, 80)}{result.brief.length > 80 ? "…" : ""}”</p>
              <ol className="mt-2 grid gap-4">
                {result.directions.map((d) => (
                  <li key={d.id} className="border-t border-border pt-3" data-testid="panel-direction" data-recommended={d.recommended ? "true" : "false"}>
                    <p className="flex flex-wrap items-baseline justify-between gap-x-4">
                      <span><span className="font-serif text-[20px] leading-tight">{d.content.name}</span> <span className="eyebrow ml-2 text-muted-foreground">{KIND_LABEL[d.kind]}{d.recommended ? " · recommended" : ""}</span></span>
                      <span className="text-sm tabular-nums text-muted-foreground">{d.fit_score === null ? "no score yet" : `${d.fit_score} of 100`}</span>
                    </p>
                    <p className="mt-1 text-sm leading-relaxed">{d.content.idea}</p>
                    {d.recommended && d.fit.reasons[0] && <p className="mt-1 text-sm text-muted-foreground">{d.fit.reasons[0].text}</p>}
                  </li>
                ))}
              </ol>
              {result.directions.some((d) => d.source === "local") && <p className="mt-3 text-sm text-warning">Basic directions, templated from the rules without Claude.</p>}
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <Button asChild data-testid="panel-open-full"><Link href={`${link}?brief=${result.id}`}>Open with reasons, shots and briefs</Link></Button>
                <button type="button" className="text-sm underline underline-offset-2" onClick={() => setResult(null)}>Ask something else</button>
              </div>
            </div>
          ) : canEdit(ws) ? (
            <div>
              <Label htmlFor="panel-brief">What do you need directions for?</Label>
              <Textarea id="panel-brief" className="mt-1.5 min-h-20" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} disabled={busy} data-testid="panel-brief" placeholder="A sentence or two about the job." />
              <div className="mt-3 flex flex-wrap items-end gap-3">
                {c.clients.length > 0 && (
                  <div className="grid gap-1"><Label htmlFor="panel-client">Client</Label>
                    <Select id="panel-client" className="h-9 min-w-40" value={clientId} onChange={(e) => setClientId(e.target.value)} disabled={busy} data-testid="panel-client">
                      <option value="">None</option>{c.clients.filter((x) => x.id !== c.profile.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </Select></div>
                )}
                <Button onClick={ask} loading={busy} disabled={text.trim().length < 5} data-testid="panel-submit">Get three directions</Button>
                {busy && <span className="text-sm text-muted-foreground" data-testid="panel-loading">Writing. This takes up to a minute.</span>}
              </div>
              {error != null && <div className="mt-3"><ErrorState title="The directions could not be written" error={error} onRetry={ask} /></div>}
            </div>
          ) : <p className="text-sm text-muted-foreground">Asking for directions needs an editor role.</p>}

          {!result && c.recent_briefs.length > 0 && (
            <div data-testid="context-recent">
              <p className="eyebrow text-muted-foreground">Asked here before</p>
              <ul className="mt-1.5 grid gap-1 text-sm">{c.recent_briefs.map((b) => <li key={b.id}><Link className="underline underline-offset-2" href={`${link}?brief=${b.id}`}>{b.brief.slice(0, 110)}{b.brief.length > 110 ? "…" : ""}</Link></li>)}</ul>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            More from the director: <Link className="underline" href={`${link}/compare`}>designer and client side by side</Link>, <Link className="underline" href={`${link}/insights`}>patterns and rejections</Link>.
          </p>
        </div>
      )}
    </DialogContent>
  );
}
