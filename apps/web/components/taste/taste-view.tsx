"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { History, Pencil, RefreshCw, Sparkles, ThumbsDown, ThumbsUp, Heart, Cpu } from "lucide-react";
import type { SeedMeter as Meter, StoredTasteGrammar, TastePaletteEntry } from "@atelier/shared";
import { contrastText, TASTE_RULES } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Label, PageHeader, Skeleton, Textarea, Input } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { SeedMeter } from "@/components/onboarding/seed-meter";

interface Weighted { term: string; weight: number }
interface Overview {
  active: {
    id: string; version: number; source: "auto" | "edit"; palette: TastePaletteEntry[]; mood: Weighted[]; subjects: Weighted[];
    composition: { rules?: string[]; observed?: Weighted[] }; lighting: { rules?: string[]; observed?: Weighted[] };
    typography: { fonts?: { family: string; role?: string }[]; observed?: string[] };
    style_brief: string; negative_brief: string; source_asset_count: number; created_at: string;
    grammar: StoredTasteGrammar | null;
  } | null;
  history: { id: string; version: number; source: string; is_active: boolean; created_at: string; source_asset_count: number }[];
  references: { id: string; thumb_url: string; caption: string | null; origin: string }[];
  feedback: { approved: number; rejected: number; favorite: number };
  rebuilding: boolean;
  lora: { enabled: boolean; eligible: number | null };
  seed: Meter;
}

export function TasteView() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const q = useQuery({
    queryKey: ["taste", ws.id],
    queryFn: () => apiFetch<Overview>(`/api/taste?workspace_id=${ws.id}`),
    refetchInterval: (s) => (s.state.data?.rebuilding ? 2000 : false),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["taste", ws.id] });

  async function rebuild() {
    try {
      await apiFetch("/api/taste", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: "rebuild" }) });
      toast.info("Rebuilding your taste profile…");
      void refresh();
    } catch (e) {
      toast.error(e);
    }
  }
  async function restore(id: string, version: number) {
    try {
      await apiFetch("/api/taste", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: "restore", profile_id: id }) });
      toast.success(`Restored version ${version} as a new version`);
      void refresh();
    } catch (e) {
      toast.error(e);
    }
  }

  if (q.isLoading) return <div className="p-8"><Skeleton className="mb-6 h-10 w-64" /><Skeleton className="mb-4 h-20" /><Skeleton className="h-64" /></div>;
  if (q.error) return <div className="p-8"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>;
  const d = q.data!;
  const t = d.active;
  const editor = canEdit(ws);

  return (
    <div className="p-8">
      <PageHeader
        title="Brand"
        description={t ? `What Atelier has learned about your look. Version ${t.version} · ${t.source === "edit" ? "edited by hand" : `built from ${t.source_asset_count} images`} · ${formatDate(t.created_at)}` : "Your brand's private taste profile — palette, mood and a style brief every generation follows."}
        actions={editor && (
          <>
            {t && !editing && <Button variant="outline" onClick={() => setEditing(true)} data-testid="edit-brief"><Pencil /> Edit brief</Button>}
            <Button variant="outline" onClick={rebuild} loading={d.rebuilding} data-testid="rebuild-taste"><RefreshCw /> {d.rebuilding ? "Rebuilding…" : "Rebuild now"}</Button>
          </>
        )}
      />
      {!t ? (
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <EmptyState
            icon={<Sparkles className="size-8" />}
            title={d.rebuilding ? "Building your taste profile…" : "No taste profile yet"}
            description={`Add at least ${TASTE_RULES.minAssetsForFirstBuild} images (inspiration, past work, product photos) and we'll build one automatically. It's private to this workspace and never used to train shared models.`}
            action={<div className="flex gap-2"><Button asChild variant="outline"><Link href={`/onboarding?ws=${ws.slug}`}>Guided setup</Link></Button>{editor && <Button onClick={rebuild} loading={d.rebuilding}>Build now</Button>}</div>}
          />
          <Card className="p-4"><SeedMeter meter={d.seed} /></Card>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <div className="grid gap-6">
            <section aria-label="Palette">
              <div className="flex h-24 overflow-hidden rounded-lg border" data-testid="taste-palette">
                {t.palette.map((p) => (
                  <div key={p.hex} className="flex flex-col justify-end p-2 text-xs" style={{ background: p.hex, color: contrastText(p.hex), flexGrow: Math.max(0.05, p.weight) }}>
                    <span className="font-mono">{p.hex}</span><span className="opacity-80">{p.role}</span>
                  </div>
                ))}
              </div>
            </section>
            {t.grammar && <Grammar g={t.grammar} />}
            {editing ? (
              <BriefEditor t={t} onDone={() => { setEditing(false); void refresh(); }} />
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
              <Rules title="Composition" rules={t.composition.rules} observed={t.composition.observed} />
              <Rules title="Lighting" rules={t.lighting.rules} observed={t.lighting.observed} />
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
            <Card className="p-4">
              <h2 className="mb-3 text-sm font-medium">Feedback loop</h2>
              <div className="grid grid-cols-3 gap-2 text-center text-sm" data-testid="feedback-counts">
                <div><ThumbsUp className="mx-auto mb-1 size-4 text-success" />{d.feedback.approved}<p className="text-xs text-muted-foreground">approved</p></div>
                <div><ThumbsDown className="mx-auto mb-1 size-4 text-danger" />{d.feedback.rejected}<p className="text-xs text-muted-foreground">rejected</p></div>
                <div><Heart className="mx-auto mb-1 size-4 text-accent" />{d.feedback.favorite}<p className="text-xs text-muted-foreground">favourites</p></div>
              </div>
              <p className="mt-3 text-xs text-muted-foreground">Approved generations join your profile at 1.5× weight; rejected ones become “avoid” patterns. The profile rebuilds automatically every {TASTE_RULES.rebuildEveryNewAssets} new images or ratings.</p>
            </Card>
            <Card className="p-4"><SeedMeter meter={d.seed} /></Card>
            <Card className="p-4">
              <h2 className="mb-2 flex items-center gap-2 text-sm font-medium"><History className="size-4" /> Versions</h2>
              <ul className="grid gap-1 text-sm" data-testid="taste-history">
                {d.history.map((h) => (
                  <li key={h.id} className="flex items-center justify-between gap-2">
                    <span>v{h.version} <span className="text-xs text-muted-foreground">{h.source} · {formatDate(h.created_at)}</span></span>
                    {h.is_active ? <Badge tone="success">active</Badge> : editor && <button className="text-xs underline" onClick={() => restore(h.id, h.version)}>Restore</button>}
                  </li>
                ))}
              </ul>
            </Card>
            <LoraCard lora={d.lora} editor={editor} />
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

function Rules({ title, rules, observed }: { title: string; rules?: string[]; observed?: Weighted[] }) {
  return (
    <Card className="p-4">
      <h3 className="mb-2 text-sm font-medium">{title}</h3>
      {rules?.length ? <ul className="list-disc space-y-1 pl-4 text-xs">{rules.map((r) => <li key={r}>{r}</li>)}</ul> : null}
      {observed?.length ? <p className="mt-2 text-xs text-muted-foreground">Seen: {observed.slice(0, 6).map((o) => o.term).join(", ")}</p> : null}
      {!rules?.length && !observed?.length && <p className="text-xs text-muted-foreground">Not enough signal yet.</p>}
    </Card>
  );
}

function BriefEditor({ t, onDone }: { t: NonNullable<Overview["active"]>; onDone: () => void }) {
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
      await apiFetch("/api/taste", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, style_brief: brief, negative_brief: neg, mood: moodList.length ? moodList : undefined }) });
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
