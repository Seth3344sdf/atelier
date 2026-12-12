"use client";
/**
 * The Director page: one or two sentences in, three directions out (most aligned, controlled
 * variation, experimental), each scored against the chosen taste profile with its reasons.
 * `?brief=<id>` opens a saved brief; `?campaign=`, `?board=`, `?asset=` say where it was opened
 * from; `?q=` prefills the text.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Compass } from "lucide-react";
import { CHANNELS, CHANNEL_IDS, type ChannelId } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState, ErrorState, Input, Label, PageHeader, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { useTasteTracks } from "@/components/taste/taste-picker";
import { DIMENSION_LABEL, TRACK_KIND_LABEL } from "@/lib/taste/model";
import { KIND_LABEL, MAX_DIRECTIONS_PER_BRIEF as MAX_DIRECTIONS, type BriefView, type DirectionView } from "@/lib/director/model";
import { DirectionCard } from "./direction-card";
import { DirectorNav } from "./director-nav";

type Brief = BriefView & { reference_urls: Record<string, string> };
interface BriefSummary { id: string; brief: string; created_at: string; directions: number; recommended: string | null; track_name: string | null }

export function DirectorView() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const briefId = params.get("brief");
  const editor = canEdit(ws);
  const tracks = useTasteTracks();
  const list = tracks.data?.tracks ?? [];

  const [text, setText] = useState(params.get("q") ?? "");
  const [trackId, setTrackId] = useState<string>("");
  const [clientId, setClientId] = useState<string>("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [strategyFor, setStrategyFor] = useState<DirectionView | null>(null);
  const [conceptFor, setConceptFor] = useState<DirectionView | null>(null);

  const briefs = useQuery({ queryKey: ["director-briefs", ws.id], queryFn: () => apiFetch<{ briefs: BriefSummary[] }>(`/api/director/briefs?workspace_id=${ws.id}`) });
  const brief = useQuery({ queryKey: ["director-brief", briefId], queryFn: () => apiFetch<Brief>(`/api/director/briefs/${briefId}`), enabled: Boolean(briefId) });

  const defaultTrack = list.find((t) => t.is_default)?.id ?? "";
  const chosenTrack = trackId || defaultTrack;
  useEffect(() => {
    if (clientId && clientId === chosenTrack) setClientId("");
  }, [clientId, chosenTrack]);

  const open = (id: string | null) => {
    const p = new URLSearchParams(params.toString());
    if (id) p.set("brief", id);
    else p.delete("brief");
    p.delete("q");
    router.push(`${pathname}${p.size ? `?${p}` : ""}`);
  };

  async function create() {
    const value = text.trim();
    if (value.length < 5) return toast.error("Write a sentence or two about the job");
    setCreating(true);
    setCreateError(null);
    try {
      const context: Record<string, string> = {};
      for (const [k, name] of [["campaign", "campaign_id"], ["board", "board_id"], ["asset", "asset_id"]] as const) if (params.get(k)) context[name] = params.get(k)!;
      const created = await apiFetch<Brief>("/api/director/briefs", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, brief: value, track_id: chosenTrack || null, client_track_id: clientId || null, context }) });
      qc.setQueryData(["director-brief", created.id], created);
      void qc.invalidateQueries({ queryKey: ["director-briefs", ws.id] });
      setText("");
      open(created.id);
    } catch (e) {
      setCreateError(e);
    } finally {
      setCreating(false);
    }
  }

  async function extend(action: { action: "more" } | { action: "push"; direction_id: string }) {
    if (!briefId) return;
    setBusy(action.action === "more" ? "more" : `push:${action.direction_id}`);
    try {
      const before = new Set(brief.data?.directions.map((d) => d.id));
      const next = await apiFetch<Brief>(`/api/director/briefs/${briefId}`, { method: "POST", body: JSON.stringify(action) });
      qc.setQueryData(["director-brief", briefId], next);
      void qc.invalidateQueries({ queryKey: ["director-briefs", ws.id] });
      const added = next.directions.find((d) => !before.has(d.id));
      if (added) requestAnimationFrame(() => document.getElementById(`direction-${added.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }

  async function shootBrief(d: DirectionView) {
    setBusy(`shoot:${d.id}`);
    try {
      const doc = await apiFetch<{ id: string }>("/api/director/documents", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, kind: "shoot_brief", direction_id: d.id }) });
      router.push(`/w/${ws.slug}/director/documents/${doc.id}`);
    } catch (e) {
      toast.error(e);
      setBusy(null);
    }
  }

  const b = brief.data;
  const profile = b?.track?.name ?? "the profile";
  const anyLocal = b?.directions.some((d) => d.source === "local") ?? false;

  return (
    <div className="p-8">
      <PageHeader title="Director" description="Describe the job in a sentence or two. You get three directions in words, each scored against your taste, with the reasons." />
      <DirectorNav current="directions" />

      {editor ? (
        <section aria-label="New brief" className="max-w-3xl">
          <Label htmlFor="director-brief">The brief</Label>
          <Textarea id="director-brief" className="mt-1.5 min-h-24 text-[15px] leading-relaxed" value={text} onChange={(e) => setText(e.target.value)} maxLength={1000}
            placeholder="For example: a winter launch for our new candle, six images for Instagram and the website." data-testid="brief-input" disabled={creating} />
          <div className="mt-4 flex flex-wrap items-end gap-4">
            {list.length > 1 && (
              <div className="grid gap-1.5">
                <Label htmlFor="director-track">Judge against</Label>
                <Select id="director-track" className="h-9 w-full sm:w-auto sm:min-w-48" value={chosenTrack} onChange={(e) => setTrackId(e.target.value)} disabled={creating} data-testid="brief-track">
                  {list.map((t) => <option key={t.id} value={t.id}>{t.name} ({TRACK_KIND_LABEL[t.kind].toLowerCase()})</option>)}
                </Select>
              </div>
            )}
            {list.length > 1 && (
              <div className="grid gap-1.5">
                <Label htmlFor="director-client">Client profile <span className="font-normal text-muted-foreground">(optional)</span></Label>
                <Select id="director-client" className="h-9 w-full sm:w-auto sm:min-w-48" value={clientId} onChange={(e) => setClientId(e.target.value)} disabled={creating} data-testid="brief-client">
                  <option value="">None</option>
                  {list.filter((t) => t.id !== chosenTrack).map((t) => <option key={t.id} value={t.id}>{t.name} ({TRACK_KIND_LABEL[t.kind].toLowerCase()})</option>)}
                </Select>
              </div>
            )}
            <Button onClick={create} loading={creating} data-testid="brief-submit">Get three directions</Button>
          </div>
          <p className="mt-2.5 text-xs text-muted-foreground">No credits. Words only: nothing is generated until you ask for images. Takes up to a minute.</p>
          {createError != null && <div className="mt-4"><ErrorState title="The directions could not be written" error={createError} onRetry={create} /></div>}
        </section>
      ) : (
        <p className="text-sm text-muted-foreground" data-testid="director-readonly">You can read the briefs of this workspace. Writing a new one needs an editor role.</p>
      )}

      <div className="mt-14" aria-live="polite">
        {creating ? (
          <div data-testid="directions-loading">
            <p className="mb-5 font-serif text-[26px] leading-snug">Reading the profile and writing three directions…</p>
            <div className="grid gap-8"><Skeleton className="h-56" /><Skeleton className="h-56" /><Skeleton className="h-56" /></div>
          </div>
        ) : briefId ? (
          brief.isLoading ? (
            <div className="grid gap-8"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-56" /><Skeleton className="h-56" /></div>
          ) : brief.error || !b ? (
            <ErrorState title="This brief could not be opened" error={brief.error} onRetry={() => brief.refetch()} />
          ) : (
            <section aria-label="Directions" data-testid="brief-result">
              <p className="eyebrow text-muted-foreground">Brief · judged against {profile}{b.client_track ? ` · client ${b.client_track.name}` : ""}</p>
              <p className="mt-2 max-w-3xl font-serif text-[26px] leading-snug" data-testid="brief-text">{b.brief}</p>
              {anyLocal && (
                <p className="mt-3 max-w-3xl text-sm text-warning" data-testid="local-note">
                  {b.directions.every((d) => d.source === "local") ? "These are basic directions" : "Some of these are basic directions"}, templated from the rules of {profile} without Claude. They show how the scoring works; the ideas are generic.
                </p>
              )}
              <ol className="mt-7 grid gap-x-8 gap-y-3 sm:grid-cols-3" data-testid="direction-summary">
                {b.directions.slice(0, 12).map((d) => (
                  <li key={d.id}>
                    <a href={`#direction-${d.id}`} className="group block border-t border-border pt-2.5">
                      <span className="eyebrow text-muted-foreground">{KIND_LABEL[d.kind]}{d.recommended ? " · recommended" : ""}</span>
                      <span className="mt-0.5 flex items-baseline justify-between gap-3">
                        <span className={cn("font-serif text-[20px] leading-tight group-hover:underline", d.recommended && "text-accent")}>{d.content.name}</span>
                        <span className="text-sm tabular-nums text-muted-foreground">{d.fit_score ?? "no score"}</span>
                      </span>
                    </a>
                  </li>
                ))}
              </ol>

              {b.disagreements.length > 0 && b.client_track && (
                <div className="mt-10 max-w-4xl" data-testid="brief-disagreements">
                  <h2 className="font-serif text-[26px] leading-tight">Settle these with {b.client_track.name} first</h2>
                  <p className="mt-1 text-sm text-muted-foreground">Where {profile} and {b.client_track.name} pull apart, from their rules. {b.disagreements.length} point{b.disagreements.length === 1 ? "" : "s"}.</p>
                  <ul className="mt-4 grid gap-5">
                    {b.disagreements.map((p, i) => (
                      <li key={i} className="text-sm leading-relaxed" data-testid="disagreement">
                        <p className="eyebrow text-muted-foreground">{DIMENSION_LABEL[p.dimension]}</p>
                        <p className="mt-1 font-medium">{p.decide}</p>
                        <p className="mt-1 text-muted-foreground">{profile}: {p.designer}</p>
                        <p className="text-muted-foreground">{b.client_track!.name}: {p.client}</p>
                        {p.touches.length > 0 && <p className="mt-1">{p.touches.map((t) => `“${t.direction}” takes ${t.side === "designer" ? `${profile}'s` : `${b.client_track!.name}'s`} side`).join("; ")}.</p>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {b.client_track && b.disagreements.length === 0 && (
                <p className="mt-8 text-sm text-muted-foreground" data-testid="brief-no-disagreements">No rule of {profile} contradicts a rule of {b.client_track.name}. <Link className="underline" href={`/w/${ws.slug}/director/compare?a=${b.track?.id ?? ""}&b=${b.client_track.id}`}>Compare them side by side</Link>.</p>
              )}

              <div className="mt-12 grid gap-12">
                {b.directions.map((d) => (
                  <DirectionCard key={d.id} d={d} profile={profile} referenceUrls={b.reference_urls} canEdit={editor} busy={busy}
                    onPush={() => extend({ action: "push", direction_id: d.id })} onShootBrief={() => shootBrief(d)} onStrategy={() => setStrategyFor(d)} onConcept={() => setConceptFor(d)} />
                ))}
              </div>
              {busy && (busy === "more" || busy.startsWith("push:")) && <div className="mt-10" data-testid="extend-loading"><Skeleton className="h-40" /></div>}
              {editor && (
                <div className="mt-12 flex flex-wrap items-center gap-3 border-t border-border pt-6">
                  <Button variant="outline" onClick={() => extend({ action: "more" })} loading={busy === "more"} disabled={Boolean(busy) || b.directions.length + 3 > MAX_DIRECTIONS} data-testid="more-directions">Three more, different from these</Button>
                  <span className="text-xs text-muted-foreground">{b.directions.length + 3 > MAX_DIRECTIONS ? `A brief holds up to ${MAX_DIRECTIONS} directions. Start a new brief to explore further.` : "No credits."}</span>
                </div>
              )}
            </section>
          )
        ) : null}
      </div>

      <section aria-label="Earlier briefs" className="mt-16 max-w-3xl">
        <h2 className="font-serif text-[22px] leading-tight">Earlier briefs</h2>
        {briefs.isLoading ? (
          <Skeleton className="mt-4 h-24" />
        ) : briefs.error ? (
          <div className="mt-4"><ErrorState error={briefs.error} onRetry={() => briefs.refetch()} /></div>
        ) : (briefs.data?.briefs.length ?? 0) === 0 ? (
          creating || briefId ? <p className="mt-3 text-sm text-muted-foreground">None yet.</p> : (
            <div className="mt-4"><EmptyState icon={<Compass className="size-8" />} title="No briefs yet" description="Write the job above in a sentence or two. The director answers with three directions and says which one fits your taste best, and why." /></div>
          )
        ) : (
          <ul className="mt-3 divide-y divide-border" data-testid="brief-list">
            {briefs.data!.briefs.map((x) => (
              <li key={x.id}>
                <button type="button" onClick={() => open(x.id)} aria-current={x.id === briefId ? "true" : undefined} className={cn("block w-full py-3 text-left hover:bg-muted/40", x.id === briefId && "bg-muted/40")} data-testid="brief-row">
                  <span className="line-clamp-2 text-sm">{x.brief}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{new Date(x.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })} · {x.directions} direction{x.directions === 1 ? "" : "s"}{x.track_name ? ` · ${x.track_name}` : ""}{x.recommended ? ` · recommended: ${x.recommended}` : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <StrategyDialog direction={strategyFor} onClose={() => setStrategyFor(null)} />
      <ConceptDialog direction={conceptFor} onClose={() => setConceptFor(null)} />
    </div>
  );
}

/** E14: a one-page strategy attached to a campaign. */
function StrategyDialog({ direction, onClose }: { direction: DirectionView | null; onClose: () => void }) {
  const ws = useWorkspace();
  const router = useRouter();
  const [campaignId, setCampaignId] = useState("");
  const [busy, setBusy] = useState(false);
  const campaigns = useQuery({ queryKey: ["campaigns", ws.id], queryFn: () => apiFetch<{ campaigns: { id: string; name: string }[] }>(`/api/campaigns?workspace_id=${ws.id}`), enabled: Boolean(direction) });
  const options = campaigns.data?.campaigns ?? [];
  const chosen = campaignId || options[0]?.id || "";
  async function make() {
    if (!direction || !chosen) return;
    setBusy(true);
    try {
      const doc = await apiFetch<{ id: string }>("/api/director/documents", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, kind: "strategy", direction_id: direction.id, campaign_id: chosen }) });
      router.push(`/w/${ws.slug}/director/documents/${doc.id}`);
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open={Boolean(direction)} onOpenChange={(o) => !o && onClose()}>
      {direction && (
        <DialogContent title="Creative strategy" description={`One page from “${direction.content.name}”: objective, audience, idea, visual pillars, formats and how success is judged. It is attached to the campaign you choose. No credits.`}>
          {campaigns.isLoading ? <Skeleton className="h-20" /> : campaigns.error ? <ErrorState error={campaigns.error} onRetry={() => campaigns.refetch()} /> : options.length === 0 ? (
            <div data-testid="strategy-no-campaigns">
              <p className="text-sm">There is no campaign to attach it to yet.</p>
              <p className="mt-1 text-sm text-muted-foreground">Use “Make it a campaign” on this direction, or create a campaign from a moodboard, then come back.</p>
            </div>
          ) : (
            <div className="grid gap-4">
              <div className="grid gap-1.5"><Label htmlFor="strategy-campaign">Campaign</Label>
                <Select id="strategy-campaign" value={chosen} onChange={(e) => setCampaignId(e.target.value)} data-testid="strategy-campaign">{options.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
              </div>
              <div className="flex justify-end"><Button onClick={make} loading={busy} data-testid="strategy-submit">Write the strategy</Button></div>
            </div>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}

/** E17: a campaign from a direction. States the credit cost before anything is generated. */
function ConceptDialog({ direction, onClose }: { direction: DirectionView | null; onClose: () => void }) {
  const ws = useWorkspace();
  const router = useRouter();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [channels, setChannels] = useState<ChannelId[]>(["instagram"]);
  const [heroes, setHeroes] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (direction) {
      setName(direction.content.name);
      setHeroes(0);
    }
  }, [direction]);
  const toggle = (c: ChannelId) => setChannels((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));
  async function make() {
    if (!direction) return;
    if (!name.trim()) return toast.error("Give the campaign a name");
    if (!channels.length) return toast.error("Choose at least one channel");
    setBusy(true);
    try {
      const r = await apiFetch<{ campaign_id: string; credits: number; generation_error: string | null }>("/api/director/concept", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, direction_id: direction.id, name: name.trim(), channels, heroes }) });
      void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
      void qc.invalidateQueries({ queryKey: ["campaigns", ws.id] });
      if (r.generation_error) toast.error(`The campaign was created, but the hero images did not start: ${r.generation_error}`);
      router.push(`/w/${ws.slug}/campaigns/${r.campaign_id}`);
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  }
  return (
    <Dialog open={Boolean(direction)} onOpenChange={(o) => !o && onClose()}>
      {direction && (
        <DialogContent title="Make it a campaign" description={`Creates a campaign from “${direction.content.name}” with the sizes for the channels you choose, copy lines to set over the images, and a storyboard for a short video.`}>
          <div className="grid gap-5">
            <div className="grid gap-1.5"><Label htmlFor="concept-name">Campaign name</Label><Input id="concept-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} data-testid="concept-name" /></div>
            <fieldset>
              <legend className="text-sm font-medium">Channels</legend>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2" data-testid="concept-channels">
                {CHANNEL_IDS.map((c) => (
                  <label key={c} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={channels.includes(c)} onChange={() => toggle(c)} /> {CHANNELS[c].label}</label>
                ))}
              </div>
            </fieldset>
            <div className="grid gap-1.5">
              <Label htmlFor="concept-heroes">Hero images to generate now</Label>
              <Select id="concept-heroes" value={String(heroes)} onChange={(e) => setHeroes(Number(e.target.value))} data-testid="concept-heroes">
                <option value="0">None yet (0 credits)</option>
                {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} image{n === 1 ? "" : "s"} ({n} credit{n === 1 ? "" : "s"})</option>)}
              </Select>
              <p className="text-xs text-muted-foreground" data-testid="concept-cost">
                {heroes === 0 ? "Creating the campaign costs nothing. You can generate images from the campaign page later." : `This will use ${heroes} credit${heroes === 1 ? "" : "s"}. You have ${ws.credits}.`} Copy lines are set as real type at export, never drawn by the image model.
              </p>
            </div>
            <div className="flex justify-end">
              <Button onClick={make} loading={busy} disabled={heroes > ws.credits} data-testid="concept-submit">{heroes ? `Create and generate · ${heroes} credit${heroes === 1 ? "" : "s"}` : "Create the campaign"}</Button>
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
