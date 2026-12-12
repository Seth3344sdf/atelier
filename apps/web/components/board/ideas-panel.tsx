"use client";
/**
 * Ideas for the board, one click each: describe, organise, what's missing, duplicates, contrast,
 * brief, identity. Claude answers when it is available; otherwise a basic version is made from the
 * images' tags and colours, and the result says which it was.
 */
import { useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { type Editor } from "tldraw";
import { Plus, X } from "lucide-react";
import { apiFetch, cn } from "@/lib/utils";
import { toast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useWorkspace } from "@/components/shell/workspace-context";
import { useBoardAssets, type BoardAsset } from "./asset-store";
import { addNote, addSwatches, focusAsset, keepOnlyFirst, organiseInto, placeImages, removeExtraPlacements, stackAssets } from "./board-actions";

type Source = "claude" | "local";
interface Gap { dimension: string; dimension_label: string; missing: string; suggestion: string; search: string }
interface Brief { objective: string; audience: string; idea: string; look: string; do: string[]; do_not: string[]; deliverables: string[] }
interface Identity {
  palette: { hex: string; role: string; name: string }[];
  type_pairing: { heading: string; body: string; why: string };
  logo_direction: string; image_rules: string[]; applications: { title: string; idea: string }[];
}
interface Stock { query: string; results: { key: string; id: string; title: string | null; thumbnail: string; license: string; attribution: string }[]; error: string | null }
interface Results {
  describe?: { description: string; source: Source; sample: number };
  organise?: { groups: { name: string; ids: string[] }[]; source: Source; sample: number; enough: boolean; applied?: number };
  gaps?: { enough: boolean; sample: number; gaps: Gap[]; covered: { label: string; present: string[] }[]; source: Source };
  duplicates?: { exact: { asset_id: string; count: number }[]; near: { ids: string[]; reason: string }[]; repetitive: { ids: string[] }[]; sample: number };
  contrast?: { enough: boolean; sample: number; min: number; axes: { key: string; board_is: string; opposite: string; library: BoardAsset[]; stock: Stock }[] };
  brief?: { brief: Brief | null; source: Source; sample: number; enough: boolean };
  identity?: { identity: Identity | null; source: Source; sample: number; enough: boolean };
}
type Kind = keyof Results;

const IDEAS: { kind: Kind; title: string; what: string; run: string; edits: boolean }[] = [
  { kind: "describe", title: "Describe", what: "Two or three sentences about this board, saved with it.", run: "Describe", edits: true },
  { kind: "organise", title: "Organise", what: "Groups images that look alike and names each group.", run: "Organise", edits: true },
  { kind: "gaps", title: "What's missing", what: "Checks subjects, shot scale, light, palette, texture and type.", run: "Check", edits: false },
  { kind: "duplicates", title: "Duplicates", what: "Finds repeated and near-identical images.", run: "Find", edits: false },
  { kind: "contrast", title: "Contrast", what: "Images that deliberately oppose this board.", run: "Find", edits: false },
  { kind: "brief", title: "Creative brief", what: "Objective, audience, idea, look, do and do not, deliverables.", run: "Write", edits: true },
  { kind: "identity", title: "Visual identity", what: "Palette with roles, type pairing, logo direction, image rules.", run: "Draft", edits: true },
];

export function SourceTag({ source }: { source: Source }) {
  return (
    <p className="eyebrow mt-2 text-muted-foreground" data-testid="idea-source" data-source={source}>
      {source === "claude" ? "Written by Claude from your board" : "Basic version · made without AI from tags and colours"}
    </p>
  );
}
const NotEnough = ({ have, need, what }: { have: number; need: number; what: string }) => (
  <p className="text-[13px] leading-relaxed text-muted-foreground" data-testid="idea-not-enough">Not enough to go on yet: {what} needs at least {need} analysed images and this board has {have}.</p>
);

export function briefAsText(name: string, b: Brief): string {
  const l = (xs: string[]) => xs.map((x) => `· ${x}`).join("\n");
  return `BRIEF: ${name}\n\nObjective\n${b.objective}\n\nAudience\n${b.audience}\n\nIdea\n${b.idea}\n\nLook\n${b.look}\n\nDo\n${l(b.do)}\n\nDo not\n${l(b.do_not)}\n\nDeliverables\n${l(b.deliverables)}`;
}

/** Thumbnails that add themselves to the board when clicked. */
function Picks({ editor, items, readonly }: { editor: Editor; items: BoardAsset[]; readonly: boolean }) {
  const [added, setAdded] = useState<Set<string>>(new Set());
  if (!items.length) return null;
  return (
    <div className="mt-2 grid grid-cols-3 gap-1.5">
      {items.map((a) => (
        <button key={a.id} type="button" disabled={readonly || added.has(a.id)} data-testid="idea-pick" title={readonly ? a.caption ?? "" : "Add to the board"}
          onClick={() => { useBoardAssets.getState().add([a]); placeImages(editor, [{ assetId: a.id, width: a.width, height: a.height }], { select: true }); setAdded((s) => new Set(s).add(a.id)); }}
          className="group relative aspect-square overflow-hidden rounded bg-muted disabled:cursor-default">
          <img src={a.thumb_url} alt={a.caption ?? ""} loading="lazy" className={cn("h-full w-full object-cover transition-opacity", added.has(a.id) && "opacity-40")} />
          {!readonly && <span className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-black/60 text-paper opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">{added.has(a.id) ? "✓" : <Plus className="size-3" />}</span>}
        </button>
      ))}
    </div>
  );
}

export function StockPicks({ editor, stock, readonly, onDismiss }: { editor: Editor; stock: Stock; readonly: boolean; onDismiss?: (key: string) => void }) {
  const ws = useWorkspace();
  const [busy, setBusy] = useState<string | null>(null);
  const [gone, setGone] = useState<Set<string>>(new Set());
  if (stock.error) return <p className="mt-2 text-[12px] text-muted-foreground" data-testid="stock-error">{stock.error}</p>;
  const list = stock.results.filter((r) => !gone.has(r.key));
  if (!list.length) return null;
  async function add(r: Stock["results"][number]) {
    setBusy(r.key);
    try {
      const out = await apiFetch<{ results: { asset_id?: string; error?: string }[] }>("/api/stock/openverse", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, ids: [r.id] }) });
      const id = out.results[0]?.asset_id;
      if (!id) throw new Error(out.results[0]?.error ?? "That image could not be saved");
      const a = await apiFetch<BoardAsset>(`/api/assets/${id}`);
      useBoardAssets.getState().add([a]);
      placeImages(editor, [{ assetId: a.id, width: a.width, height: a.height }], { select: true });
      setGone((s) => new Set(s).add(r.key));
      toast.success("Saved to your library with its licence and credit");
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="mt-2">
      <p className="text-[11px] text-muted-foreground">Open licence, from Openverse · “{stock.query}”</p>
      <div className="mt-1.5 grid grid-cols-3 gap-1.5">
        {list.map((r) => (
          <div key={r.key} className="group relative aspect-square overflow-hidden rounded bg-muted" data-testid="stock-pick">
            <button type="button" disabled={readonly || busy !== null} onClick={() => void add(r)} title={`${r.attribution}. Click to save and add.`} className="block h-full w-full">
              <img src={r.thumbnail} alt={r.title ?? ""} loading="lazy" referrerPolicy="no-referrer" className={cn("h-full w-full object-cover", busy === r.key && "opacity-40")} />
            </button>
            <span className="pointer-events-none absolute bottom-1 left-1 rounded bg-black/60 px-1 text-[9px] uppercase tracking-wide text-paper">{r.license}</span>
            {onDismiss && !readonly && (
              <button type="button" aria-label="Not for this board" onClick={() => { setGone((s) => new Set(s).add(r.key)); onDismiss(r.key); }}
                className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-black/60 text-paper opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100"><X className="size-3" /></button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function IdeasPanel({ editor, boardId, boardName, readonly, onClose }: { editor: Editor; boardId: string; boardName: string; readonly: boolean; onClose: () => void }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const assets = useBoardAssets((s) => s.assets);
  const [busy, setBusy] = useState<Kind | null>(null);
  const [res, setRes] = useState<Results>({});
  const [errors, setErrors] = useState<Partial<Record<Kind, string>>>({});
  const [gapFinds, setGapFinds] = useState<Record<string, BoardAsset[] | "loading">>({});
  const [confirmKit, setConfirmKit] = useState(false);
  const [savingKit, setSavingKit] = useState(false);

  async function run(kind: Kind) {
    if (busy) return;
    setBusy(kind);
    setErrors((e) => ({ ...e, [kind]: undefined }));
    try {
      if (kind === "contrast") {
        const r = await apiFetch<NonNullable<Results["contrast"]>>(`/api/boards/${boardId}/recommendations?mode=contrast&stock=1`);
        setRes((x) => ({ ...x, contrast: r }));
      } else {
        const r = await apiFetch<Record<string, unknown>>(`/api/boards/${boardId}/ideas`, { method: "POST", body: JSON.stringify({ kind }) });
        if (kind === "organise") {
          const o = r as unknown as NonNullable<Results["organise"]>;
          const applied = o.enough ? organiseInto(editor, o.groups) : 0;
          setRes((x) => ({ ...x, organise: { ...o, applied } }));
        } else if (kind === "brief") {
          const b = r as unknown as NonNullable<Results["brief"]>;
          if (b.brief) addNote(editor, briefAsText(boardName, b.brief));
          setRes((x) => ({ ...x, brief: b }));
        } else setRes((x) => ({ ...x, [kind]: r }));
        if (kind === "describe") {
          void qc.invalidateQueries({ queryKey: ["boards", ws.id] });
          qc.setQueryData<{ board: { description: string | null; description_source: string | null } }>(["board", boardId], (d) => (d ? { ...d, board: { ...d.board, description: (r as { description: string }).description, description_source: (r as { source: string }).source } } : d));
        }
      }
    } catch (e) {
      setErrors((x) => ({ ...x, [kind]: e instanceof Error ? e.message : "That did not work. Try again." }));
    } finally {
      setBusy(null);
    }
  }

  async function findGap(g: Gap) {
    setGapFinds((s) => ({ ...s, [g.missing]: "loading" }));
    try {
      const r = await apiFetch<{ items: BoardAsset[] }>("/api/assets/search", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, q: g.search, limit: 12 }) });
      const onBoard = new Set(Object.keys(assets).filter((id) => focusable(id)));
      setGapFinds((s) => ({ ...s, [g.missing]: r.items.filter((a) => !onBoard.has(a.id)).slice(0, 6) }));
    } catch (e) {
      toast.error(e);
      setGapFinds((s) => { const n = { ...s }; delete n[g.missing]; return n; });
    }
  }
  const focusable = (assetId: string) => editor.getCurrentPageShapes().some((s) => s.type === "atelier-image" && (s.props as { assetId: string }).assetId === assetId);

  async function saveToKit(identity: Identity) {
    setSavingKit(true);
    try {
      const kit = await apiFetch<{ colors?: { hex: string; name: string; role: string }[]; do_list?: string[] }>(`/api/brand-kit?workspace_id=${ws.id}`);
      const have = new Set((kit.colors ?? []).map((c) => c.hex.toLowerCase()));
      const colors = [...(kit.colors ?? []), ...identity.palette.filter((p) => !have.has(p.hex.toLowerCase())).map((p) => ({ hex: p.hex, name: p.name.slice(0, 40), role: p.role }))].slice(0, 12);
      const rules = new Set(kit.do_list ?? []);
      const do_list = [...(kit.do_list ?? []), ...identity.image_rules.map((r) => r.slice(0, 200)).filter((r) => !rules.has(r))].slice(0, 20);
      await apiFetch("/api/brand-kit", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, colors, do_list }) });
      toast.success("Added to your brand kit. Nothing already there was removed.");
      setConfirmKit(false);
    } catch (e) {
      toast.error(e);
    } finally {
      setSavingKit(false);
    }
  }

  const Thumbs = ({ ids }: { ids: string[] }) => (
    <div className="flex flex-wrap gap-1">
      {ids.slice(0, 8).map((id) => (
        <button key={id} type="button" onClick={() => focusAsset(editor, id)} title="Show on the board" className="size-11 overflow-hidden rounded bg-muted">
          {assets[id] && <img src={assets[id]!.thumb_url} alt={assets[id]!.caption ?? ""} className="h-full w-full object-cover" />}
        </button>
      ))}
    </div>
  );
  const small = "rounded border border-border px-2 py-1 text-[12px] text-muted-foreground transition-colors hover:border-ink/30 hover:text-ink";

  function body(kind: Kind) {
    const r = res;
    switch (kind) {
      case "describe":
        return r.describe && (r.describe.sample === 0 ? <NotEnough have={0} need={1} what="A description" /> : (
          <><p className="text-[13px] leading-relaxed" data-testid="idea-description">{r.describe.description}</p><SourceTag source={r.describe.source} /><p className="mt-1 text-[11px] text-muted-foreground">Saved. It shows under the board’s name in Boards.</p></>
        ));
      case "organise":
        return r.organise && (!r.organise.enough ? <NotEnough have={r.organise.sample} need={4} what="Organising" /> : (
          <>
            <p className="text-[13px] leading-relaxed" data-testid="idea-organised">Made {r.organise.applied} group{r.organise.applied === 1 ? "" : "s"}: {r.organise.groups.map((g) => `${g.name} (${g.ids.length})`).join(", ")}.</p>
            <SourceTag source={r.organise.source} />
            <button type="button" className={cn(small, "mt-2")} onClick={() => { editor.undo(); setRes((x) => ({ ...x, organise: undefined })); }} data-testid="idea-organise-undo">Undo</button>
          </>
        ));
      case "gaps":
        return r.gaps && (!r.gaps.enough ? <NotEnough have={r.gaps.sample} need={4} what="A coverage check" /> : r.gaps.gaps.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">Nothing obvious is missing across the six dimensions. Based on {r.gaps.sample} images.</p>
        ) : (
          <>
            <ul className="space-y-3">
              {r.gaps.gaps.map((g) => {
                const found = gapFinds[g.missing];
                return (
                  <li key={g.missing} data-testid="idea-gap">
                    <p className="eyebrow text-muted-foreground">{g.dimension_label}</p>
                    <p className="text-[13px] font-medium">{g.missing}</p>
                    <p className="text-[13px] leading-relaxed text-muted-foreground">{g.suggestion}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <button type="button" className={small} onClick={() => void findGap(g)} disabled={found === "loading"} data-testid="idea-gap-search">{found === "loading" ? "Searching…" : `Search library: “${g.search}”`}</button>
                      <Link href={`/w/${ws.slug}/library?q=${encodeURIComponent(g.search)}`} className="text-[12px] text-muted-foreground underline underline-offset-2 hover:text-ink">Open in Library</Link>
                    </div>
                    {Array.isArray(found) && (found.length ? <Picks editor={editor} items={found} readonly={readonly} /> : <p className="mt-1.5 text-[12px] text-muted-foreground">Nothing like this in your library yet.</p>)}
                  </li>
                );
              })}
            </ul>
            <SourceTag source={r.gaps.source} />
            <p className="mt-1 text-[11px] text-muted-foreground">Based on {r.gaps.sample} images.</p>
          </>
        ));
      case "duplicates": {
        const d = r.duplicates;
        if (!d) return null;
        const none = !d.exact.length && !d.near.length && !d.repetitive.length;
        return none ? <p className="text-[13px] text-muted-foreground" data-testid="idea-no-duplicates">No duplicates or repeats among {d.sample} images.</p> : (
          <div className="space-y-3">
            {d.exact.length > 0 && (
              <div data-testid="dup-exact">
                <p className="text-[13px] font-medium">Placed more than once</p>
                <div className="mt-1"><Thumbs ids={d.exact.map((e) => e.asset_id)} /></div>
                {!readonly && <button type="button" className={cn(small, "mt-1.5")} data-testid="dup-remove-exact" onClick={() => { const n = removeExtraPlacements(editor, d.exact.map((e) => e.asset_id)); toast.success(`Removed ${n} extra cop${n === 1 ? "y" : "ies"}`); setRes((x) => ({ ...x, duplicates: { ...d, exact: [] } })); }}>Keep one of each</button>}
              </div>
            )}
            {d.near.map((g, i) => (
              <div key={`n${i}`} data-testid="dup-near">
                <p className="text-[13px] font-medium">The same picture, {g.ids.length} files</p>
                <p className="text-[11px] text-muted-foreground">{g.reason === "hash" ? "Matched pixel for pixel after resizing." : "Matched by visual similarity."}</p>
                <div className="mt-1"><Thumbs ids={g.ids} /></div>
                {!readonly && (
                  <div className="mt-1.5 flex gap-2">
                    <button type="button" className={small} onClick={() => { stackAssets(editor, g.ids); }} data-testid="dup-stack">Stack</button>
                    <button type="button" className={small} data-testid="dup-keep-first" onClick={() => { keepOnlyFirst(editor, g.ids); setRes((x) => ({ ...x, duplicates: { ...d, near: d.near.filter((y) => y !== g) } })); }}>Keep the first, remove the rest</button>
                  </div>
                )}
              </div>
            ))}
            {d.repetitive.map((g, i) => (
              <div key={`r${i}`} data-testid="dup-repetitive">
                <p className="text-[13px] font-medium">{g.ids.length} images saying the same thing</p>
                <div className="mt-1"><Thumbs ids={g.ids} /></div>
                {!readonly && <button type="button" className={cn(small, "mt-1.5")} onClick={() => { stackAssets(editor, g.ids); }}>Stack them</button>}
              </div>
            ))}
            <p className="text-[11px] text-muted-foreground">Measured, not guessed: file identity, a perceptual hash and visual similarity. Removing from the board keeps the images in your library. Undo with Ctrl/⌘ + Z.</p>
          </div>
        );
      }
      case "contrast":
        return r.contrast && (!r.contrast.enough ? <NotEnough have={r.contrast.sample} need={r.contrast.min} what="Contrast" /> : r.contrast.axes.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">This board is already mixed in tone, warmth and saturation, so there is no single direction to oppose.</p>
        ) : (
          <div className="space-y-4">
            {r.contrast.axes.map((a) => (
              <div key={a.key} data-testid="idea-contrast-axis">
                <p className="text-[13px]"><span className="text-muted-foreground">Your board is</span> {a.board_is}. <span className="text-muted-foreground">Try</span> {a.opposite}.</p>
                {a.library.length ? <Picks editor={editor} items={a.library} readonly={readonly} /> : <p className="mt-1 text-[12px] text-muted-foreground">Nothing in your library pulls this way yet.</p>}
                <StockPicks editor={editor} stock={a.stock} readonly={readonly} />
              </div>
            ))}
            <p className="text-[11px] text-muted-foreground">Axes are measured from the colours of the images.</p>
          </div>
        ));
      case "brief":
        return r.brief && (!r.brief.enough || !r.brief.brief ? <NotEnough have={r.brief.sample} need={3} what="A brief" /> : (
          <>
            <dl className="space-y-2 text-[13px] leading-relaxed" data-testid="brief-result">
              {([["Objective", r.brief.brief.objective], ["Audience", r.brief.brief.audience], ["Idea", r.brief.brief.idea], ["Look", r.brief.brief.look]] as const).map(([k, v]) => (
                <div key={k}><dt className="eyebrow text-muted-foreground">{k}</dt><dd>{v}</dd></div>
              ))}
              {([["Do", r.brief.brief.do], ["Do not", r.brief.brief.do_not], ["Deliverables", r.brief.brief.deliverables]] as const).map(([k, v]) => (
                <div key={k}><dt className="eyebrow text-muted-foreground">{k}</dt><dd><ul className="list-disc pl-4">{v.map((x) => <li key={x}>{x}</li>)}</ul></dd></div>
              ))}
            </dl>
            <SourceTag source={r.brief.source} />
            <p className="mt-1 text-[11px] text-muted-foreground">Added to the board as a note.</p>
            <Link href={`/w/${ws.slug}/boards/${boardId}/brief`} target="_blank" className={cn(small, "mt-2 inline-block")} data-testid="idea-brief-print">Open the printable page</Link>
          </>
        ));
      case "identity": {
        const idn = r.identity?.identity;
        return r.identity && (!r.identity.enough || !idn ? <NotEnough have={r.identity.sample} need={3} what="An identity sheet" /> : (
          <>
            <div data-testid="identity-result" className="space-y-3 text-[13px] leading-relaxed">
              <div className="flex gap-1.5">
                {idn.palette.map((p) => (
                  <div key={p.hex} className="min-w-0 flex-1">
                    <div className="h-12 rounded" style={{ background: p.hex }} />
                    <p className="mt-1 truncate text-[11px]">{p.role}</p>
                    <p className="truncate font-mono text-[10px] uppercase text-muted-foreground">{p.hex}</p>
                  </div>
                ))}
              </div>
              <div><p className="eyebrow text-muted-foreground">Type</p><p><span className="text-muted-foreground">Headings:</span> {idn.type_pairing.heading}</p><p><span className="text-muted-foreground">Body:</span> {idn.type_pairing.body}</p><p className="mt-1 text-muted-foreground">{idn.type_pairing.why}</p></div>
              <div><p className="eyebrow text-muted-foreground">Logo direction</p><p>{idn.logo_direction}</p></div>
              <div><p className="eyebrow text-muted-foreground">Image rules</p><ul className="list-disc pl-4">{idn.image_rules.map((x) => <li key={x}>{x}</li>)}</ul></div>
              <div><p className="eyebrow text-muted-foreground">Applications</p><ul className="space-y-1">{idn.applications.map((a) => <li key={a.title}><span className="font-medium">{a.title}.</span> {a.idea}</li>)}</ul></div>
            </div>
            <SourceTag source={r.identity.source} />
            <p className="mt-1 text-[11px] text-muted-foreground">A starting direction from {r.identity.sample} images, not a finished identity.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {!readonly && <button type="button" className={small} onClick={() => { addSwatches(editor, idn.palette.map((p) => p.hex), { labels: idn.palette.map((p) => p.role) }); }} data-testid="identity-swatches">Put the palette on the board</button>}
              {!readonly && <button type="button" className={small} onClick={() => setConfirmKit(true)} data-testid="identity-save-kit">Save to brand kit…</button>}
              <Link href={`/w/${ws.slug}/boards/${boardId}/brief?doc=identity`} target="_blank" className={small}>Printable page</Link>
            </div>
            <Dialog open={confirmKit} onOpenChange={setConfirmKit}>
              <DialogContent title="Add this to your brand kit?" description="Your brand kit steers every image Atelier makes for this workspace.">
                <div className="grid gap-3 text-sm">
                  <p>This adds {idn.palette.length} colours and {idn.image_rules.length} image rules to the kit. Colours and rules already in the kit stay as they are. Type and logo direction are not saved: they are suggestions in words.</p>
                  <div className="flex gap-1.5">{idn.palette.map((p) => <span key={p.hex} className="h-8 flex-1 rounded" style={{ background: p.hex }} />)}</div>
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" onClick={() => setConfirmKit(false)}>Cancel</Button>
                    <Button onClick={() => void saveToKit(idn)} loading={savingKit} data-testid="identity-confirm-kit">Add to brand kit</Button>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
          </>
        ));
      }
    }
  }

  return (
    <aside className="flex w-[340px] max-w-full shrink-0 flex-col border-l bg-white max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-[400]" aria-label="Ideas" data-testid="ideas-panel">
      <div className="flex items-center justify-between border-b px-4 py-3">
        <h2 className="text-sm font-medium">Ideas for this board</h2>
        <button type="button" onClick={onClose} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-ink" aria-label="Close ideas"><X className="size-4" /></button>
      </div>
      <ul className="flex-1 divide-y divide-border overflow-y-auto">
        {IDEAS.map((idea) => {
          const disabled = idea.edits && readonly;
          return (
            <li key={idea.kind} className="px-4 py-3" data-testid={`idea-${idea.kind}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-serif text-[19px] leading-tight">{idea.title}</h3>
                  <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground">{idea.what}</p>
                </div>
                <button type="button" onClick={() => void run(idea.kind)} disabled={busy !== null || disabled} data-testid={`idea-run-${idea.kind}`}
                  title={disabled ? "You can view this board but not change it" : undefined}
                  className="shrink-0 rounded-md border border-ink/20 px-2.5 py-1 text-[12px] transition-colors hover:border-ink/45 hover:bg-ink/[0.04] disabled:opacity-45">
                  {busy === idea.kind ? "Working…" : res[idea.kind] ? "Again" : idea.run}
                </button>
              </div>
              {errors[idea.kind] && <p className="mt-2 rounded border border-danger/40 px-2 py-1.5 text-[12px] text-danger" role="alert">{errors[idea.kind]}</p>}
              {res[idea.kind] && busy !== idea.kind && <div className="mt-3">{body(idea.kind)}</div>}
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
