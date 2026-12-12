"use client";
/**
 * The Brand page: one taste profile at a time (the default brand profile, or `?track=<id>`).
 * Palette, what Claude learned, the six dimensions with editable and lockable rules, the brief,
 * references, prediction accuracy, how learning is weighted, locks, versions.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { History, Pencil, RefreshCw, Sparkles, ThumbsDown, ThumbsUp, Heart, Cpu, Lock } from "lucide-react";
import type { SeedMeter as Meter, StoredTasteGrammar, TastePaletteEntry } from "@atelier/shared";
import { contrastText, TASTE_RULES } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Label, PageHeader, Skeleton, Textarea, Input } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { ApiError, apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { SeedMeter } from "@/components/onboarding/seed-meter";
import type { DimensionKey, SignalKind, TasteDimensions, TasteLocks, TrackKind } from "@/lib/taste/model";
import { isColorLocked, lockedItems, type LockTarget } from "@/lib/taste/locks";
import type { AccuracySummary } from "@/lib/taste/weights";
import { DimensionCards, LockButton, type DimensionExample } from "./dimension-cards";
import { TrackSwitcher, type TrackTab } from "./track-switcher";
import { AccuracyCard, LearningExplainer } from "./learning-panel";
import { TasteNav } from "./taste-nav";
import { DriftBanner } from "./drift-banner";

interface Weighted { term: string; weight: number }
interface BlendInfo { sources: { name: string; weight: number }[]; rules: { dimension: DimensionKey; text: string; from: string[] }[]; conflicts: { dimension: DimensionKey; kept: { text: string; from: string }; dropped: { text: string; from: string } }[] }
interface Overview {
  tracks: TrackTab[];
  track: { id: string; kind: TrackKind; name: string; is_default: boolean; locks: TasteLocks; learning_paused: boolean; blend: BlendInfo | null };
  weights?: Partial<Record<SignalKind, number>>;
  active: {
    id: string; version: number; source: "auto" | "edit" | "seed" | "blend"; palette: TastePaletteEntry[]; mood: Weighted[]; subjects: Weighted[];
    composition: { rules?: string[]; observed?: Weighted[] }; lighting: { rules?: string[]; observed?: Weighted[] };
    typography: { fonts?: { family: string; role?: string }[]; observed?: string[] };
    style_brief: string; negative_brief: string; source_asset_count: number; created_at: string;
    grammar: StoredTasteGrammar | null;
    dimensions: TasteDimensions;
    dimensions_source: "claude" | "grammar" | "local";
  } | null;
  examples: Record<DimensionKey, DimensionExample[]>;
  history: { id: string; version: number; source: string; is_active: boolean; created_at: string; source_asset_count: number; change_note: string | null }[];
  references: { id: string; thumb_url: string; caption: string | null; origin: string }[];
  feedback: { approved: number; rejected: number; favorite: number };
  signals: Partial<Record<SignalKind, number>>;
  accuracy: AccuracySummary;
  excluded_boards: { id: string; name: string }[];
  rebuilding: boolean;
  lora: { enabled: boolean; eligible: number | null };
  seed: Meter;
}

const SOURCE_LABEL: Record<string, string> = { auto: "learned", edit: "edited by hand", seed: "copied", blend: "blended" };

export function TasteView() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const trackParam = useSearchParams().get("track");
  const [editing, setEditing] = useState(false);
  const [building, setBuilding] = useState(false);
  const q = useQuery({
    queryKey: ["taste", ws.id, trackParam],
    queryFn: () => apiFetch<Overview>(`/api/taste?workspace_id=${ws.id}${trackParam ? `&track_id=${trackParam}` : ""}`),
    refetchInterval: (s) => (s.state.data?.rebuilding ? 2000 : false),
    // A profile that is gone or not yours (404) is final; anything else gets two more tries.
    retry: (count, err) => count < 2 && !(err instanceof ApiError && err.status < 500),
  });
  const conflicts = useQuery({
    queryKey: ["taste-conflicts", ws.id, trackParam],
    queryFn: () => apiFetch<{ conflicts: { id: string }[] }>(`/api/taste/conflicts?workspace_id=${ws.id}${trackParam ? `&track_id=${trackParam}` : ""}`),
    staleTime: 60_000,
    retry: false,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["taste-conflicts", ws.id] });
    void qc.invalidateQueries({ queryKey: ["taste-drift", ws.id] });
    void qc.invalidateQueries({ queryKey: ["taste", ws.id] });
    void qc.invalidateQueries({ queryKey: ["taste-tracks", ws.id] });
  };
  const select = (id: string | null) => {
    setEditing(false);
    router.replace(id ? `${pathname}?track=${id}` : pathname, { scroll: false });
  };

  async function rebuild() {
    const isDefault = q.data?.track.is_default ?? true;
    setBuilding(!isDefault);
    try {
      await apiFetch("/api/taste", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: "rebuild", track_id: q.data?.track.id }) });
      if (isDefault) toast.info("Rebuilding your taste profile…");
      else toast.success("Rebuilt from what this profile has learned");
      refresh();
    } catch (e) {
      toast.error(e);
    } finally {
      setBuilding(false);
    }
  }
  async function restore(id: string, version: number) {
    try {
      await apiFetch("/api/taste", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: "restore", profile_id: id }) });
      toast.success(`Restored version ${version} as a new version`);
      refresh();
    } catch (e) {
      toast.error(e);
    }
  }
  async function lock(target: LockTarget, locked: boolean) {
    try {
      await apiFetch("/api/taste", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: "lock", track_id: q.data?.track.id, target, locked }) });
      refresh();
    } catch (e) {
      toast.error(e);
    }
  }

  if (q.isLoading) return <div className="p-8"><Skeleton className="mb-6 h-10 w-64" /><Skeleton className="mb-4 h-20" /><Skeleton className="h-64" /></div>;
  if (q.error) {
    return (
      <div className="p-8">
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
        {trackParam && <p className="mt-4 text-sm"><button className="underline underline-offset-4" onClick={() => select(null)}>Back to the brand profile</button></p>}
      </div>
    );
  }
  const d = q.data!;
  const t = d.active;
  const track = d.track;
  const editor = canEdit(ws);
  const busy = d.rebuilding || building;
  const locks = lockedItems(track.locks);
  const regionCount = (d.signals.region_like ?? 0) + (d.signals.region_dislike ?? 0);
  const learningHref = `/w/${ws.slug}/taste/learning${track.is_default ? "" : `?track=${track.id}`}`;
  const about = track.is_default
    ? "What Atelier has learned about your look."
    : track.kind === "personal" ? "Your own taste, separate from the brand. Only you can see it." : `A separate ${track.kind} profile with its own history.`;

  return (
    <div className="p-8">
      <PageHeader
        title="Brand"
        description={t ? `${about} Version ${t.version} · ${t.source === "auto" ? `built from ${t.source_asset_count} images` : SOURCE_LABEL[t.source] ?? t.source} · ${formatDate(t.created_at)}` : track.is_default ? "Your brand's private taste profile — palette, mood and a style brief every generation follows." : about}
        actions={editor && (
          <>
            {t && !editing && <Button variant="outline" onClick={() => setEditing(true)} data-testid="edit-brief"><Pencil /> Edit brief</Button>}
            <Button variant="outline" onClick={rebuild} loading={busy} data-testid="rebuild-taste"><RefreshCw /> {busy ? "Rebuilding…" : "Rebuild now"}</Button>
          </>
        )}
      />
      <TrackSwitcher tracks={d.tracks} currentId={track.id} editable={editor} onSelect={select} onChanged={refresh} />
      <TasteNav current="profile" count={{ learning: conflicts.data?.conflicts.length }} />
      <nav aria-label="Related" className="-mt-4 mb-6 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted-foreground" data-testid="brand-links">
        <Link className="underline decoration-ink/20 underline-offset-4 hover:text-ink" href={`/w/${ws.slug}/dna`}>Taste DNA</Link>
        <Link className="underline decoration-ink/20 underline-offset-4 hover:text-ink" href={`/w/${ws.slug}/library?product=1`}>Product photos</Link>
        <Link className="underline decoration-ink/20 underline-offset-4 hover:text-ink" href={`/w/${ws.slug}/settings?tab=brand`}>Brand kit and past campaigns</Link>
      </nav>
      {t && <DriftBanner trackId={track.id} onChanged={refresh} />}
      {(conflicts.data?.conflicts.length ?? 0) > 0 && (
        <p className="mb-6 text-sm" role="status" data-testid="conflicts-notice">
          {conflicts.data!.conflicts.length === 1 ? "One preference contradicts another." : `${conflicts.data!.conflicts.length} preferences contradict each other.`}{" "}
          <Link className="underline underline-offset-4" href={`${learningHref}`}>See and settle {conflicts.data!.conflicts.length === 1 ? "it" : "them"}</Link>
        </p>
      )}
      {track.blend && (
        <details className="mb-6 text-sm" data-testid="blend-card">
          <summary className="cursor-pointer">
            Blended from {track.blend.sources.map((x) => `${x.name} (${Math.round(x.weight * 100)}%)`).join(" and ")}
            <span className="text-muted-foreground"> · {track.blend.rules.length} rules merged, {track.blend.conflicts.length} conflict{track.blend.conflicts.length === 1 ? "" : "s"} settled by weight</span>
          </summary>
          <ul className="mt-3 grid gap-1.5" data-testid="blend-provenance">
            {track.blend.rules.map((r) => <li key={`${r.dimension}:${r.text}`}>{r.text} <span className="text-xs text-muted-foreground">from {r.from.join(" and ")}</span></li>)}
            {track.blend.conflicts.map((c) => <li key={`x${c.dropped.text}`} className="text-muted-foreground"><span className="line-through decoration-danger/60">{c.dropped.text}</span> <span className="text-xs">from {c.dropped.from}, dropped in favour of “{c.kept.text}” from {c.kept.from}</span></li>)}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">This is where the profile started. Rules you have edited since are shown in the cards below.</p>
        </details>
      )}
      {track.learning_paused && (
        <p className="mb-6 rounded-md border border-warning/30 bg-warning/5 px-4 py-3 text-sm" role="status" data-testid="paused-banner">
          Learning is paused for this profile. Ratings, saves and marked parts are not being recorded for it.
        </p>
      )}
      {!t ? (
        track.is_default ? (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
            <EmptyState
              icon={<Sparkles className="size-8" />}
              title={d.rebuilding ? "Building your taste profile…" : "No taste profile yet"}
              description={`Add at least ${TASTE_RULES.minAssetsForFirstBuild} images (inspiration, past work, product photos) and we'll build one automatically. It's private to this workspace and never used to train shared models.`}
              action={<div className="flex gap-2"><Button asChild variant="outline"><Link href={`/onboarding?ws=${ws.slug}`}>Guided setup</Link></Button>{editor && <Button onClick={rebuild} loading={d.rebuilding}>Build now</Button>}</div>}
            />
            <aside className="grid content-start gap-4">
              <Card className="p-4"><SeedMeter meter={d.seed} /></Card>
              <LearningExplainer counts={d.signals} weights={d.weights} settingsHref={learningHref} />
            </aside>
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]" data-testid="track-empty">
            <EmptyState
              icon={<Sparkles className="size-8" />}
              title="This profile has not learned anything yet"
              description="Choose it under Taste when you create images, then approve, favourite or reject the drafts, or mark the parts of an image you like. It builds itself once three images are liked."
              action={editor && <Button onClick={rebuild} loading={busy} variant="outline">Build from what it has</Button>}
            />
            <aside className="grid content-start gap-4">
              <AccuracyCard accuracy={d.accuracy} trackName={track.name} />
              <LearningExplainer counts={d.signals} weights={d.weights} settingsHref={learningHref} />
            </aside>
          </div>
        )
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="grid min-w-0 gap-6">
            <section aria-label="Palette">
              <div className="flex h-24 overflow-hidden rounded-lg border" data-testid="taste-palette">
                {t.palette.map((p) => {
                  const locked = isColorLocked(track.locks, p.hex);
                  return (
                    <div key={p.hex} className="group/swatch relative flex flex-col justify-end p-2 text-xs" style={{ background: p.hex, color: contrastText(p.hex), flexGrow: Math.max(0.05, p.weight) }} data-testid="palette-color" data-locked={locked}>
                      {(editor || locked) && (
                        <span className={`absolute right-1 top-1 rounded bg-[#08080a]/70 transition-opacity focus-within:opacity-100 group-hover/swatch:opacity-100 ${locked ? "" : "md:opacity-0"}`}>
                          <LockButton locked={locked} label={`the colour ${p.hex}`} onToggle={() => void lock({ type: "color", hex: p.hex }, !locked)} disabled={!editor} testId="lock-color" />
                        </span>
                      )}
                      <span className="font-mono">{p.hex}</span><span className="opacity-80">{p.role}</span>
                    </div>
                  );
                })}
              </div>
            </section>
            {t.grammar && <Grammar g={t.grammar} />}
            <DimensionCards dimensions={t.dimensions} examples={d.examples} locks={track.locks} trackId={track.id} editable={editor} source={t.dimensions_source} onChanged={refresh} />
            {editing ? (
              <BriefEditor t={t} trackId={track.id} onDone={() => { setEditing(false); refresh(); }} />
            ) : (
              <Card className="p-5">
                <h2 className="mb-2 font-serif text-[22px] leading-tight">Style brief</h2>
                <p className="whitespace-pre-line text-sm leading-relaxed" data-testid="taste-brief">{t.style_brief}</p>
                {t.negative_brief && (<><h3 className="mb-1 mt-4 text-sm font-medium">Avoid</h3><p className="text-sm text-muted-foreground">{t.negative_brief}</p></>)}
              </Card>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              <Terms title="Mood" items={t.mood} />
              <Terms title="Subjects" items={t.subjects} />
            </div>
            <section>
              <h2 className="mb-3 font-serif text-[22px] leading-tight">Reference images <span className="text-sm font-normal text-muted-foreground">— sent with every generation as temporary references</span></h2>
              {d.references.length === 0 ? (
                <p className="text-sm text-muted-foreground">No references selected yet.</p>
              ) : (
                <div className="grid grid-cols-3 gap-2 md:grid-cols-5 xl:grid-cols-7" data-testid="taste-references">
                  {d.references.map((r) => (
                    <Link key={r.id} href={`/w/${ws.slug}/library?asset=${r.id}`} className="block overflow-hidden rounded-md border">
                      <img src={r.thumb_url} alt={r.caption ?? "Reference"} className="aspect-square w-full object-cover" />
                    </Link>
                  ))}
                </div>
              )}
            </section>
          </div>
          <aside className="grid content-start gap-4">
            <AccuracyCard accuracy={d.accuracy} trackName={track.name} />
            <Card className="p-4">
              <h2 className="mb-3 text-sm font-medium">Feedback so far</h2>
              <div className="grid grid-cols-3 gap-2 text-center text-sm" data-testid="feedback-counts">
                <div><ThumbsUp className="mx-auto mb-1 size-4 text-success" />{d.feedback.approved}<p className="text-xs text-muted-foreground">approved</p></div>
                <div><ThumbsDown className="mx-auto mb-1 size-4 text-danger" />{d.feedback.rejected}<p className="text-xs text-muted-foreground">rejected</p></div>
                <div><Heart className="mx-auto mb-1 size-4 text-accent" />{d.feedback.favorite}<p className="text-xs text-muted-foreground">favourites</p></div>
              </div>
              <p className="mt-3 text-xs text-muted-foreground">
                {regionCount === 1 ? "1 marked part of an image." : `${regionCount} marked parts of images.`}
                {track.is_default ? ` The profile rebuilds on its own every ${TASTE_RULES.rebuildEveryNewAssets} new images or after new ratings.` : " The profile rebuilds on its own after new ratings."}
              </p>
            </Card>
            <LearningExplainer counts={d.signals} weights={d.weights} settingsHref={learningHref} />
            <Card className="p-4" data-testid="locked-list">
              <h2 className="mb-2 flex items-center gap-2 text-sm font-medium"><Lock className="size-4" /> Locked</h2>
              {locks.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nothing is locked. Use the lock beside a rule, a dimension or a colour to keep it exactly as it is when the profile rebuilds.</p>
              ) : (
                <ul className="grid gap-1.5 text-xs">
                  {locks.map((l) => (
                    <li key={l.label} className="flex items-start justify-between gap-2" data-testid="locked-item">
                      <span className="leading-relaxed">{l.label}</span>
                      {editor && <button className="shrink-0 underline underline-offset-2" onClick={() => void lock(l.target, false)}>Unlock</button>}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            {track.is_default && d.excluded_boards.length > 0 && (
              <Card className="p-4" data-testid="excluded-boards">
                <h2 className="mb-2 text-sm font-medium">Boards kept out of learning</h2>
                <ul className="grid gap-1 text-xs">
                  {d.excluded_boards.map((b) => <li key={b.id}><Link className="underline underline-offset-2" href={`/w/${ws.slug}/boards/${b.id}`}>{b.name}</Link></li>)}
                </ul>
                <p className="mt-2 text-xs text-muted-foreground">Images that sit only on these boards do not feed the profile. Change this on the Boards page.</p>
              </Card>
            )}
            {track.is_default && <Card className="p-4"><SeedMeter meter={d.seed} /></Card>}
            <Card className="p-4">
              <h2 className="mb-2 flex items-center gap-2 text-sm font-medium"><History className="size-4" /> Versions</h2>
              <ul className="grid gap-2 text-sm" data-testid="taste-history">
                {d.history.map((h) => (
                  <li key={h.id} className="flex items-start justify-between gap-2">
                    <span>
                      v{h.version} <span className="text-xs text-muted-foreground">{SOURCE_LABEL[h.source] ?? h.source} · {formatDate(h.created_at)}</span>
                      {h.change_note && <span className="block text-xs text-muted-foreground">{h.change_note}</span>}
                    </span>
                    {h.is_active ? <Badge tone="success">active</Badge> : editor && <button className="text-xs underline" onClick={() => restore(h.id, h.version)} data-testid="restore-version">Restore</button>}
                  </li>
                ))}
              </ul>
            </Card>
            {track.is_default && <LoraCard lora={d.lora} editor={editor} />}
          </aside>
        </div>
      )}
    </div>
  );
}

/** What Claude learned from looking at the images together (taste harness v2). */
function Grammar({ g }: { g: StoredTasteGrammar }) {
  const confidence = { low: "Low confidence: add more of your own work", medium: "Medium confidence", high: "High confidence" }[g.confidence];
  return (
    <Card className="p-5" data-testid="taste-grammar">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="eyebrow text-muted-foreground">What Atelier learned</p>
        <p className="text-xs text-muted-foreground">{confidence} · from {g.images_seen} images</p>
      </div>
      <p className="text-gold mt-3 inline-block font-serif text-[28px] italic leading-snug">{g.essence}</p>
      <div className="mt-5 grid gap-5 md:grid-cols-2">
        <List title="Signature moves" items={g.signature_moves} />
        <List title="Never" items={g.never} />
        {g.materials.length > 0 && <List title="Materials and finish" items={g.materials} />}
        {g.motifs.length > 0 && <List title="Motifs, when invited" items={g.motifs.map((m) => `${m.motif}: ${m.use_when}`)} />}
      </div>
      <p className="mt-5 text-sm"><span className="font-medium">Palette use. </span><span className="text-muted-foreground">{g.palette_usage}</span></p>
      {g.gaps.length > 0 && (
        <div className="mt-5 rounded-md border border-border bg-background p-4">
          <p className="eyebrow text-accent">To sharpen it, add</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">{g.gaps.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
    </Card>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted-foreground">{items.map((x) => <li key={x}>{x}</li>)}</ul>
    </div>
  );
}

function Terms({ title, items }: { title: string; items: Weighted[] }) {
  return (
    <Card className="p-4">
      <h3 className="mb-2 text-sm font-medium">{title}</h3>
      {items.length === 0 ? <p className="text-xs text-muted-foreground">Not enough signal yet.</p> : (
        <div className="flex flex-wrap gap-1.5">{items.slice(0, 12).map((m) => <span key={m.term} className="rounded-sm bg-muted px-2 py-0.5 text-xs" title={`${Math.round(m.weight * 100)}%`}>{m.term}</span>)}</div>
      )}
    </Card>
  );
}

function BriefEditor({ t, trackId, onDone }: { t: NonNullable<Overview["active"]>; trackId: string; onDone: () => void }) {
  const ws = useWorkspace();
  const [brief, setBrief] = useState(t.style_brief);
  const [neg, setNeg] = useState(t.negative_brief);
  const [mood, setMood] = useState(t.mood.map((m) => m.term).join(", "));
  const [busy, setBusy] = useState(false);
  const words = brief.trim().split(/\s+/).filter(Boolean).length;
  async function save() {
    setBusy(true);
    try {
      const moodList = mood.split(",").map((m) => m.trim()).filter(Boolean).slice(0, 16);
      await apiFetch("/api/taste", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, track_id: trackId, style_brief: brief, negative_brief: neg, mood: moodList.length ? moodList : undefined }) });
      toast.success("Saved as a new version");
      onDone();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="grid gap-4 p-5" data-testid="brief-editor">
      <div className="grid gap-1.5">
        <Label htmlFor="brief">Style brief <span className="font-normal text-muted-foreground">({words} words · aim for {TASTE_RULES.briefMinWords}–{TASTE_RULES.briefMaxWords})</span></Label>
        <Textarea id="brief" value={brief} onChange={(e) => setBrief(e.target.value)} className="min-h-48" maxLength={3000} />
      </div>
      <div className="grid gap-1.5"><Label htmlFor="neg">Avoid</Label><Textarea id="neg" value={neg} onChange={(e) => setNeg(e.target.value)} maxLength={2000} /></div>
      <div className="grid gap-1.5"><Label htmlFor="mood">Mood words (comma-separated)</Label><Input id="mood" value={mood} onChange={(e) => setMood(e.target.value)} /></div>
      <p className="text-xs text-muted-foreground">Saving creates a new version; the previous one stays in history and can be restored.</p>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
        <Button onClick={save} loading={busy} disabled={brief.trim().length < 50} data-testid="save-brief">Save new version</Button>
      </div>
    </Card>
  );
}

function LoraCard({ lora, editor }: { lora: Overview["lora"]; editor: boolean }) {
  const ws = useWorkspace();
  const [busy, setBusy] = useState(false);
  async function train() {
    setBusy(true);
    try {
      await apiFetch("/api/taste", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: "train_lora" }) });
      toast.success("Training started");
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="p-4" data-testid="lora-card">
      <h2 className="mb-2 flex items-center gap-2 text-sm font-medium"><Cpu className="size-4" /> Private brand model {!lora.enabled && <Badge>Coming soon</Badge>}</h2>
      <p className="text-xs text-muted-foreground">
        A fine-tuned model for this brand only, trained exclusively on images you marked “we own this — allow AI training”. Saved inspiration and stock are never used.
      </p>
      {lora.enabled && (
        <div className="mt-3 flex items-center justify-between text-sm">
          <span>{lora.eligible} eligible images</span>
          {editor && <Button size="sm" onClick={train} loading={busy} disabled={(lora.eligible ?? 0) < 10}>Train</Button>}
        </div>
      )}
    </Card>
  );
}
