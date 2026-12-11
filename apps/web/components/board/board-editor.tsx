"use client";
import "tldraw/tldraw.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { createShapeId, Tldraw, useEditor, useValue, type Editor, type TLShape, type TLShapeId, type TLShapePartial } from "tldraw";
import { createClient, type RealtimeChannel } from "@supabase/supabase-js";
import { getAssetUrls } from "@tldraw/assets/selfHosted";
import { ArrowLeft, Frame, Grid3x3, LayoutDashboard, Megaphone, PanelLeft, Palette, Search, StickyNote, Tag, Wand2 } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ErrorState, Input, Spinner, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { fitBox, gridLayout, masonryLayout } from "@/lib/board-layout";
import { SIZE_PRESETS, CHANNELS, CHANNEL_IDS, type ChannelId } from "@atelier/shared";
import { useBoardAssets, type BoardAsset } from "./asset-store";
import { NOTE_COLORS, shapeUtils, type ImageCardShape, type NoteShape, type SlotShape, type SwatchShape } from "./shapes";

interface BoardResponse {
  board: { id: string; workspace_id: string; name: string; is_moodboard: boolean; is_template: boolean; tldraw_snapshot: Record<string, unknown> | null; updated_at: string };
  pending: { id: string; asset_id: string }[];
  assets: BoardAsset[];
  role: "owner" | "editor" | "viewer";
}

interface ItemRow {
  shape_id: string;
  kind: "image" | "note" | "swatch" | "frame" | "generation_slot";
  asset_id: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  rotation: number;
  z: number;
  group_id: string | null;
  note: string | null;
}

const KIND: Record<string, ItemRow["kind"]> = { "atelier-image": "image", "atelier-note": "note", "atelier-swatch": "swatch", frame: "frame", "atelier-slot": "generation_slot" };
const ASSET_MIME = "application/x-atelier-asset";
const TLDRAW_ASSETS = getAssetUrls({ baseUrl: "/tldraw-assets" });
const CURSOR_COLORS = ["#c2512f", "#1b6ca8", "#2f7d4f", "#7b4fd1", "#d9822b", "#e56fa8"];

/** Mirror tldraw shapes into board_items rows (queryable server-side). */
function deriveItems(editor: Editor): ItemRow[] {
  return editor.getCurrentPageShapesSorted().flatMap((s, z) => {
    const kind = KIND[s.type];
    if (!kind) return [];
    const t = editor.getShapePageTransform(s.id);
    const p = t.point();
    const props = s.props as { w?: number; h?: number; assetId?: string; text?: string; hex?: string; name?: string };
    const parent = s.parentId.startsWith("shape:") ? editor.getShape(s.parentId as TLShapeId) : undefined;
    return [{
      shape_id: s.id,
      kind,
      asset_id: props.assetId || null,
      x: p.x,
      y: p.y,
      w: props.w ?? 0,
      h: props.h ?? 0,
      rotation: t.rotation(),
      z,
      group_id: parent?.type === "frame" ? parent.id : null,
      note: props.text ?? props.hex ?? props.name ?? null,
    }];
  });
}

function imageShapes(editor: Editor, ids?: TLShapeId[]): ImageCardShape[] {
  const list = ids ? ids.map((id) => editor.getShape(id)).filter((s): s is TLShape => Boolean(s)) : editor.getSelectedShapes();
  return list.filter((s): s is ImageCardShape => s.type === "atelier-image");
}

export function BoardEditor({ boardId }: { boardId: string }) {
  const ws = useWorkspace();
  const add = useBoardAssets((s) => s.add);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [panelOpen, setPanelOpen] = useState(true);
  const materialized = useRef<string[]>([]);

  const q = useQuery({
    queryKey: ["board", boardId],
    queryFn: () => apiFetch<BoardResponse>(`/api/boards/${boardId}`),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (q.data) add(q.data.assets);
  }, [q.data, add]);

  const readonly = q.data?.role === "viewer" || !canEdit(ws);

  // ---- autosave -----------------------------------------------------------
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const save = useCallback(async () => {
    if (!editor || readonly) return;
    setSaveState("saving");
    try {
      await apiFetch(`/api/boards/${boardId}`, {
        method: "PUT",
        body: JSON.stringify({ snapshot: editor.getSnapshot().document, items: deriveItems(editor), materialized: materialized.current }),
      });
      materialized.current = [];
      setSaveState((s) => (s === "saving" ? "saved" : s));
    } catch (e) {
      setSaveState("error");
      toast.error(e);
    }
  }, [editor, boardId, readonly]);

  useEffect(() => {
    if (!editor || readonly) return;
    const unlisten = editor.store.listen(
      () => {
        setSaveState("dirty");
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void save(), 1000);
      },
      { source: "user", scope: "document" },
    );
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (timer.current) {
        void save();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      unlisten();
      window.removeEventListener("beforeunload", beforeUnload);
      if (timer.current) {
        clearTimeout(timer.current);
        void save();
      }
    };
  }, [editor, save, readonly]);

  // Placed queued items on mount: persist them now (the store listener wasn't attached yet).
  useEffect(() => {
    if (!editor || readonly || materialized.current.length === 0) return;
    setSaveState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), 300);
  }, [editor, save, readonly]);

  const onMount = useCallback(
    (ed: Editor) => {
      const data = q.data!;
      ed.user.updateUserPreferences({ colorScheme: "dark" }); // the canvas matches the room
      if (data.board.tldraw_snapshot) {
        try {
          ed.loadSnapshot({ document: data.board.tldraw_snapshot as never });
        } catch (e) {
          console.error("snapshot load failed", e);
          toast.error("Some board content could not be restored");
        }
      }
      ed.updateInstanceState({ isReadonly: readonly });
      // Library items queued for this board (extension saves, uploads, bulk "add to board").
      // onMount can run twice on the same store (React strict mode, remounts), so only place
      // assets that aren't on the page yet; the save right after mount clears the queue.
      if (data.pending.length && !readonly) {
        const onPage = new Set(
          ed.getCurrentPageShapes().filter((s) => s.type === "atelier-image").map((s) => (s as ImageCardShape).props.assetId),
        );
        const todo = data.pending.filter((p) => !onPage.has(p.asset_id));
        const bounds = ed.getCurrentPageBounds();
        const assets = useBoardAssets.getState().assets;
        const placed = gridLayout(
          todo.map((p) => ({ id: p.asset_id, ...fitBox(assets[p.asset_id]?.width ?? null, assets[p.asset_id]?.height ?? null, 240) })),
          { originX: bounds ? bounds.maxX + 80 : 0, originY: bounds ? bounds.minY : 0, columns: 4, cell: 240 },
        );
        if (placed.length) {
          ed.createShapes<ImageCardShape>(placed.map((p) => ({ id: createShapeId(), type: "atelier-image", x: p.x, y: p.y, props: { assetId: p.id, w: p.w, h: p.h } })));
        }
        materialized.current = data.pending.map((p) => p.id);
      }
      // Dropped/pasted files are uploaded to the library (never embedded as data URLs).
      ed.registerExternalContentHandler("files", async ({ files, point }) => {
        const images = files.filter((f) => f.type.startsWith("image/"));
        if (!images.length) return;
        const fd = new FormData();
        fd.set("workspace_id", ws.id);
        fd.set("kind", "inspiration");
        for (const f of images.slice(0, 20)) fd.append("files", f);
        try {
          const r = await apiFetch<{ results: { id?: string; error?: string }[] }>("/api/upload", { method: "POST", body: fd });
          const ids = r.results.map((x) => x.id).filter((x): x is string => Boolean(x));
          const fresh = await Promise.all(ids.map((id) => apiFetch<BoardAsset>(`/api/assets/${id}`)));
          useBoardAssets.getState().add(fresh);
          const origin = point ?? ed.getViewportPageBounds().center;
          ed.createShapes<ImageCardShape>(fresh.map((a, i) => ({ id: createShapeId(), type: "atelier-image", x: origin.x + i * 30, y: origin.y + i * 30, props: { assetId: a.id, ...fitBox(a.width, a.height) } })));
        } catch (e) {
          toast.error(e);
        }
      });
      // No URL unfurling or remote fetching from the board: images from the web come in via the extension, one at a time.
      ed.registerExternalContentHandler("url", () => toast.info("To save an image from the web, use the Atelier browser extension."));
      ed.registerExternalContentHandler("embed", () => undefined);
      setEditor(ed);
      // Test hook (non-production only): lets e2e tests select shapes deterministically.
      if (process.env.NODE_ENV !== "production") (window as unknown as { __atelierEditor?: Editor }).__atelierEditor = ed;
      if (ed.getCurrentPageShapeIds().size > 0) ed.zoomToFit();
    },
    [q.data, readonly, ws.id],
  );

  if (q.isLoading) return <div className="grid h-full place-items-center"><Spinner /></div>;
  if (q.error || !q.data) return <div className="p-8"><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div>;

  return (
    <div className="flex h-full flex-col">
      <BoardToolbar
        board={q.data.board}
        editor={editor}
        readonly={readonly}
        saveState={saveState}
        panelOpen={panelOpen}
        onTogglePanel={() => setPanelOpen((v) => !v)}
      />
      <div className="flex min-h-0 flex-1">
        {panelOpen && !readonly && <LibraryPanel editor={editor} />}
        <div
          className="relative min-w-0 flex-1"
          data-testid="board-canvas"
          onDragOverCapture={(e) => {
            if (e.dataTransfer.types.includes(ASSET_MIME)) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
            }
          }}
          onDropCapture={(e) => {
            const raw = e.dataTransfer.getData(ASSET_MIME);
            if (!raw || !editor || readonly) return;
            e.preventDefault();
            e.stopPropagation();
            const a = JSON.parse(raw) as BoardAsset;
            useBoardAssets.getState().add([a]);
            const p = editor.screenToPage({ x: e.clientX, y: e.clientY });
            const box = fitBox(a.width, a.height);
            editor.createShape<ImageCardShape>({ id: createShapeId(), type: "atelier-image", x: p.x - box.w / 2, y: p.y - box.h / 2, props: { assetId: a.id, ...box } });
          }}
        >
          <Tldraw
            shapeUtils={shapeUtils}
            onMount={onMount}
            licenseKey={process.env.NEXT_PUBLIC_TLDRAW_LICENSE_KEY}
            assetUrls={TLDRAW_ASSETS}
            components={{ PageMenu: null, InFrontOfTheCanvas: () => <Presence boardId={boardId} /> }}
          />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------
function BoardToolbar({ board, editor, readonly, saveState, panelOpen, onTogglePanel }: { board: BoardResponse["board"]; editor: Editor | null; readonly: boolean; saveState: string; panelOpen: boolean; onTogglePanel: () => void }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [genOpen, setGenOpen] = useState(false);
  const [campaignOpen, setCampaignOpen] = useState(false);
  const [name, setName] = useState(board.name);
  const selectionCount = useValue("sel", () => editor?.getSelectedShapeIds().length ?? 0, [editor]);

  const addNote = useCallback(() => {
    if (!editor) return;
    const c = editor.getViewportPageBounds().center;
    const id = createShapeId();
    editor.createShape<NoteShape>({ id, type: "atelier-note", x: c.x - 100, y: c.y - 80, props: { color: NOTE_COLORS[Math.floor(Math.random() * NOTE_COLORS.length)]! } });
    editor.select(id);
    editor.setEditingShape(id);
  }, [editor]);

  const swatches = useCallback(() => {
    if (!editor) return;
    const imgs = imageShapes(editor);
    if (!imgs.length) return toast.info("Select one or more images to pull swatches from");
    const assets = useBoardAssets.getState().assets;
    const shapes: TLShapePartial<SwatchShape>[] = [];
    for (const img of imgs) {
      const b = editor.getShapePageBounds(img.id)!;
      const pal = (assets[img.props.assetId]?.palette ?? []).slice(0, 5);
      if (!pal.length) toast.info("Palette not ready yet for one image — try again in a moment");
      pal.forEach((p, i) => shapes.push({ id: createShapeId(), type: "atelier-swatch", x: b.minX + i * 72, y: b.maxY + 16, props: { w: 64, h: 84, hex: p.hex, label: `${Math.round(p.proportion * 100)}%` } }));
    }
    editor.createShapes(shapes);
  }, [editor]);

  const frame = useCallback(() => {
    if (!editor) return;
    const ids = editor.getSelectedShapeIds().filter((id) => editor.getShape(id)?.type !== "frame");
    if (ids.length < 1) return toast.info("Select the shapes to group into a frame");
    const b = editor.getSelectionPageBounds()!;
    const id = createShapeId();
    const pad = 32;
    const count = editor.getCurrentPageShapes().filter((s) => s.type === "frame").length;
    // Explicit page parent: otherwise tldraw nests the new frame inside any frame that contains its origin.
    editor.createShape({ id, type: "frame", parentId: editor.getCurrentPageId(), x: b.minX - pad, y: b.minY - pad - 8, props: { w: b.width + pad * 2, h: b.height + pad * 2 + 8, name: `Group ${count + 1}` } });
    editor.sendToBack([id]);
    editor.reparentShapes(ids, id);
    editor.select(id);
  }, [editor]);

  const arrange = useCallback(
    (mode: "grid" | "masonry") => {
      if (!editor) return;
      const sel = editor.getSelectedShapes();
      // Arrange inside a selected frame, the current selection, or everything at the top level.
      const frameSel = sel.length === 1 && sel[0]!.type === "frame" ? sel[0]! : null;
      const targets = frameSel
        ? editor.getSortedChildIdsForParent(frameSel.id).map((id) => editor.getShape(id)!).filter((s) => s.type !== "frame")
        : sel.length > 1
          ? sel
          : editor.getCurrentPageShapesSorted().filter((s) => s.parentId === editor.getCurrentPageId() && s.type !== "frame");
      if (targets.length < 2) return;
      const local = frameSel !== null;
      const bounds = local ? { minX: 32, minY: 40 } : editor.getSelectionPageBounds() ?? editor.getCurrentPageBounds() ?? { minX: 0, minY: 0 };
      const items = targets.map((s) => ({ id: s.id, w: (s.props as { w: number }).w, h: (s.props as { h: number }).h }));
      const placed = mode === "grid" ? gridLayout(items, { originX: bounds.minX, originY: bounds.minY }) : masonryLayout(items, { originX: bounds.minX, originY: bounds.minY });
      editor.run(() => {
        for (const p of placed) {
          const s = editor.getShape(p.id as TLShapeId)!;
          const resizable = s.type === "atelier-image" || s.type === "atelier-slot";
          if (local) editor.updateShape({ id: s.id, type: s.type, x: p.x, y: p.y, rotation: 0, ...(resizable ? { props: { w: p.w, h: p.h } } : {}) });
          else {
            const parentPoint = editor.getPointInParentSpace(s.id, { x: p.x, y: p.y });
            editor.updateShape({ id: s.id, type: s.type, x: parentPoint.x, y: parentPoint.y, rotation: 0, ...(resizable ? { props: { w: p.w, h: p.h } } : {}) });
          }
        }
        if (frameSel) {
          const maxX = Math.max(...placed.map((p) => p.x + p.w)) + 32;
          const maxY = Math.max(...placed.map((p) => p.y + p.h)) + 32;
          editor.updateShape({ id: frameSel.id, type: "frame", props: { w: maxX, h: maxY } });
        }
      });
    },
    [editor],
  );

  const tag = useCallback(async () => {
    if (!editor) return;
    const ids = [...new Set(imageShapes(editor).map((s) => s.props.assetId))];
    if (!ids.length) return toast.info("Select images to tag");
    const t = window.prompt(`Tags for ${ids.length} image(s), comma separated`);
    if (!t) return;
    try {
      await apiFetch("/api/assets", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, asset_ids: ids, add_tags: t.split(",").map((x) => x.trim()).filter(Boolean) }) });
      const fresh = await Promise.all(ids.map((id) => apiFetch<BoardAsset>(`/api/assets/${id}`)));
      useBoardAssets.getState().add(fresh);
      toast.success(`Tagged ${ids.length} image(s)`);
      void qc.invalidateQueries({ queryKey: ["assets", ws.id] });
    } catch (e) {
      toast.error(e);
    }
  }, [editor, ws.id, qc]);

  // Keyboard shortcuts (Alt+…) — tldraw keeps its own defaults.
  useEffect(() => {
    if (!editor || readonly) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || editor.getEditingShapeId()) return;
      const k = e.code;
      const map: Record<string, () => void> = { KeyN: addNote, KeyF: frame, KeyG: () => arrange("grid"), KeyM: () => arrange("masonry"), KeyS: swatches, KeyT: () => void tag(), KeyI: () => setGenOpen(true) };
      if (map[k]) {
        e.preventDefault();
        map[k]!();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editor, readonly, addNote, frame, arrange, swatches, tag]);

  async function rename() {
    if (name.trim() && name !== board.name) await apiFetch(`/api/boards/${board.id}`, { method: "PATCH", body: JSON.stringify({ name: name.trim() }) }).catch((e) => toast.error(e));
  }

  return (
    <div className="flex flex-wrap items-center gap-1 border-b bg-white px-3 py-2">
      <Link href={`/w/${ws.slug}/boards`} className="rounded p-1.5 hover:bg-muted" aria-label="Back to boards"><ArrowLeft className="size-4" /></Link>
      <input aria-label="Board name" className="w-80 max-w-full truncate rounded px-2 py-1 font-serif text-[22px] leading-tight hover:bg-muted/60 focus:bg-muted/60" value={name} disabled={readonly} onChange={(e) => setName(e.target.value)} onBlur={rename} />
      <span className="mr-2 text-xs text-muted-foreground" data-testid="save-state">
        {readonly ? "View only" : saveState === "saving" ? "Saving…" : saveState === "dirty" ? "Unsaved changes" : saveState === "error" ? "Save failed — retrying on next change" : "Saved"}
      </span>
      {!readonly && (
        <>
          <Tool icon={PanelLeft} label="Library panel" onClick={onTogglePanel} active={panelOpen} />
          <Tool icon={StickyNote} label="Sticky note (Alt+N)" onClick={addNote} />
          <Tool icon={Palette} label="Swatches from selected images (Alt+S)" onClick={swatches} />
          <Tool icon={Frame} label="Group selection into a frame (Alt+F)" onClick={frame} testId="frame-selection" />
          <Tool icon={Grid3x3} label="Auto-arrange: grid (Alt+G)" onClick={() => arrange("grid")} />
          <Tool icon={LayoutDashboard} label="Auto-arrange: masonry (Alt+M)" onClick={() => arrange("masonry")} />
          <Tool icon={Tag} label="Tag selected images (Alt+T)" onClick={() => void tag()} testId="tag-selection" />
          <Tool icon={Wand2} label="Generate onto the board (Alt+I)" onClick={() => setGenOpen(true)} />
          {selectionCount > 0 && <span className="ml-1 text-xs text-muted-foreground">{selectionCount} selected</span>}
          <div className="ml-auto flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              <input
                type="checkbox"
                defaultChecked={board.is_moodboard}
                onChange={(e) => void apiFetch(`/api/boards/${board.id}`, { method: "PATCH", body: JSON.stringify({ is_moodboard: e.target.checked }) }).then(() => qc.invalidateQueries({ queryKey: ["board", board.id] }))}
              />
              Moodboard
            </label>
            {ws.role === "owner" && (
              <label className="flex items-center gap-1 text-xs text-muted-foreground" title="Template boards appear in the template gallery while your workspace's showcase is on (Settings → General). Only CC0, generated and brand-owned images are shown.">
                <input
                  type="checkbox"
                  data-testid="board-template-toggle"
                  defaultChecked={board.is_template}
                  onChange={(e) => {
                    const on = e.target.checked;
                    void apiFetch(`/api/boards/${board.id}`, { method: "PATCH", body: JSON.stringify({ is_template: on, ...(on ? { template_category: "moodboard" } : {}) }) })
                      .then(() => {
                        void qc.invalidateQueries({ queryKey: ["board", board.id] });
                        toast.info(on ? "Marked as a template. It's listed in the gallery while your showcase is on (Settings → General)." : "No longer a template.");
                      })
                      .catch((err) => toast.error(err));
                  }}
                />
                Template
              </label>
            )}
            {board.is_moodboard && <Button size="sm" onClick={() => setCampaignOpen(true)} data-testid="make-campaign"><Megaphone /> Make campaign</Button>}
          </div>
        </>
      )}
      <GenerateOnBoard open={genOpen} onOpenChange={setGenOpen} editor={editor} boardId={board.id} />
      <MakeCampaign open={campaignOpen} onOpenChange={setCampaignOpen} boardId={board.id} boardName={board.name} />
    </div>
  );
}

function Tool({ icon: Icon, label, onClick, active, testId }: { icon: typeof Frame; label: string; onClick: () => void; active?: boolean; testId?: string }) {
  return (
    <button onClick={onClick} title={label} aria-label={label} data-testid={testId} className={cn("rounded p-1.5 hover:bg-muted", active && "bg-muted")}>
      <Icon className="size-4" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Library side panel (drag into the canvas)
// ---------------------------------------------------------------------------
function LibraryPanel({ editor }: { editor: Editor | null }) {
  const ws = useWorkspace();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 300);
    return () => clearTimeout(t);
  }, [q]);
  const list = useInfiniteQuery({
    queryKey: ["assets", ws.id, "panel", debounced],
    queryFn: ({ pageParam }) => apiFetch<{ items: BoardAsset[]; nextCursor: string | null }>(`/api/assets?workspace_id=${ws.id}${debounced ? `&q=${encodeURIComponent(debounced)}` : ""}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`),
    initialPageParam: null as string | null,
    getNextPageParam: (l) => l.nextCursor,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];

  function addAtCenter(a: BoardAsset, offset = 0) {
    if (!editor) return;
    useBoardAssets.getState().add([a]);
    const c = editor.getViewportPageBounds().center;
    const box = fitBox(a.width, a.height);
    editor.createShape<ImageCardShape>({ id: createShapeId(), type: "atelier-image", x: c.x - box.w / 2 + offset, y: c.y - box.h / 2 + offset, props: { assetId: a.id, ...box } });
  }

  return (
    <aside className="flex w-64 shrink-0 flex-col border-r bg-white" aria-label="Library">
      <div className="border-b p-2">
        <div className="relative">
          <Search className="absolute left-2 top-2.5 size-4 text-muted-foreground" />
          <Input className="pl-7" placeholder="Search library" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search library panel" />
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">Drag images onto the board, or double-click to add.</p>
      </div>
      <div className="grid flex-1 auto-rows-min grid-cols-2 gap-2 overflow-y-auto p-2" data-testid="library-panel">
        {list.isLoading && <Spinner />}
        {items.map((a, i) => (
          <img
            key={a.id}
            src={a.thumb_url}
            alt={a.caption ?? ""}
            draggable
            data-testid="panel-asset"
            onDragStart={(e) => {
              e.dataTransfer.setData(ASSET_MIME, JSON.stringify(a));
              e.dataTransfer.effectAllowed = "copy";
            }}
            onDoubleClick={() => addAtCenter(a, (i % 5) * 20)}
            className="aspect-square w-full cursor-grab rounded border object-cover"
          />
        ))}
        {list.hasNextPage && (
          <button className="col-span-2 py-2 text-xs underline" onClick={() => void list.fetchNextPage()}>Load more</button>
        )}
        {!list.isLoading && items.length === 0 && <p className="col-span-2 p-2 text-xs text-muted-foreground">No images yet.</p>}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------------------
// Presence: Supabase Realtime when configured, otherwise polling fallback.
// Rendered in front of the canvas, positioned in page space.
// ---------------------------------------------------------------------------
interface Peer {
  userId: string;
  name: string;
  color: string;
  cursor: { x: number; y: number } | null;
}

function Presence({ boardId }: { boardId: string }) {
  const editor = useEditor();
  const ws = useWorkspace();
  const [peers, setPeers] = useState<Peer[]>([]);
  const color = CURSOR_COLORS[Math.abs([...ws.userId].reduce((h, c) => h * 31 + c.charCodeAt(0), 7)) % CURSOR_COLORS.length]!;
  const cursor = useValue("cursor", () => editor.inputs.currentPagePoint, [editor]);
  const camera = useValue("camera", () => editor.getCamera(), [editor]);
  const latest = useRef(cursor);
  latest.current = cursor;

  useEffect(() => {
    const me = { userId: ws.userId, name: ws.userEmail.split("@")[0] ?? "me", color };
    if (ws.supabase) {
      const sb = createClient(ws.supabase.url, ws.supabase.anonKey);
      const ch: RealtimeChannel = sb.channel(`board:${boardId}`, { config: { presence: { key: ws.userId } } });
      ch.on("presence", { event: "sync" }, () => {
        const state = ch.presenceState<Peer>();
        setPeers(Object.values(state).flat().filter((p) => p.userId !== ws.userId));
      }).subscribe((status) => {
        if (status === "SUBSCRIBED") void ch.track({ ...me, cursor: null });
      });
      const t = setInterval(() => void ch.track({ ...me, cursor: { x: latest.current.x, y: latest.current.y } }), 250);
      return () => {
        clearInterval(t);
        void sb.removeChannel(ch);
      };
    }
    let stop = false;
    const tick = async () => {
      try {
        const r = await apiFetch<{ others: Peer[] }>(`/api/boards/${boardId}/presence`, { method: "POST", body: JSON.stringify({ color, cursor: { x: latest.current.x, y: latest.current.y } }) });
        if (!stop) setPeers(r.others);
      } catch {
        // ignore
      }
      if (!stop) setTimeout(tick, 2000);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [boardId, ws.supabase, ws.userId, ws.userEmail, color]);

  void camera;
  return (
    <>
      {peers.length > 0 && (
        <div className="pointer-events-none absolute right-3 top-14 z-[300] flex gap-1" data-testid="presence">
          {peers.map((p) => (
            <span key={p.userId} className="rounded-full px-2 py-0.5 text-[11px] text-paper" style={{ background: p.color }}>{p.name}</span>
          ))}
        </div>
      )}
      {peers.map((p) => {
        if (!p.cursor) return null;
        const s = editor.pageToViewport(p.cursor);
        return (
          <div key={p.userId} className="pointer-events-none absolute z-[300]" style={{ left: s.x, top: s.y }}>
            <svg width="16" height="16" viewBox="0 0 16 16"><path d="M0 0 L12 6 L6 8 L4 14 Z" fill={p.color} /></svg>
            <span className="ml-3 rounded px-1 text-[10px] text-paper" style={{ background: p.color }}>{p.name}</span>
          </div>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------------------
// Generate onto the board (creates generation slots)
// ---------------------------------------------------------------------------
function GenerateOnBoard({ open, onOpenChange, editor, boardId }: { open: boolean; onOpenChange: (o: boolean) => void; editor: Editor | null; boardId: string }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [prompt, setPrompt] = useState("");
  const [preset, setPreset] = useState("ig_post");
  const [n, setN] = useState(4);
  const [busy, setBusy] = useState(false);
  async function go() {
    if (!editor || !prompt.trim()) return;
    setBusy(true);
    try {
      const refs = [...new Set(imageShapes(editor).map((s) => s.props.assetId))].slice(0, 14);
      const g = await apiFetch<{ id: string; width: number; height: number }>("/api/generate", {
        method: "POST",
        body: JSON.stringify({ workspace_id: ws.id, board_id: boardId, mode: refs.length ? "references" : "generate", prompt, size_preset: preset, num_outputs: n, reference_asset_ids: refs }),
      });
      const c = editor.getViewportPageBounds().center;
      const box = fitBox(g.width, g.height, 300);
      editor.createShapes<SlotShape>(
        Array.from({ length: n }, (_, i) => ({ id: createShapeId(), type: "atelier-slot", x: c.x - ((box.w + 24) * n) / 2 + i * (box.w + 24), y: c.y - box.h / 2, props: { ...box, generationId: g.id, status: "queued", prompt, assetId: "", index: i } })),
      );
      onOpenChange(false);
      setPrompt("");
      void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Generate onto this board" description="Selected images are used as references. Your brand taste is applied automatically.">
        <div className="grid gap-3">
          <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Our product on a sunlit beach, morning light" aria-label="Prompt" />
          <div className="flex gap-2">
            <select className="h-9 rounded-md border px-2 text-sm" value={preset} onChange={(e) => setPreset(e.target.value)} aria-label="Size">
              {SIZE_PRESETS.filter((p) => p.social).map((p) => <option key={p.id} value={p.id}>{p.label} {p.width}×{p.height}</option>)}
            </select>
            <select className="h-9 rounded-md border px-2 text-sm" value={n} onChange={(e) => setN(Number(e.target.value))} aria-label="Count">
              {[1, 2, 4].map((x) => <option key={x} value={x}>{x} image{x > 1 ? "s" : ""}</option>)}
            </select>
          </div>
          <div className="flex justify-end"><Button onClick={go} loading={busy}><Wand2 /> Generate ({n} credit{n > 1 ? "s" : ""})</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function MakeCampaign({ open, onOpenChange, boardId, boardName }: { open: boolean; onOpenChange: (o: boolean) => void; boardId: string; boardName: string }) {
  const ws = useWorkspace();
  const router = useRouter();
  const [name, setName] = useState(`${boardName} campaign`);
  const [brief, setBrief] = useState("");
  const [channels, setChannels] = useState<ChannelId[]>(["instagram"]);
  const [busy, setBusy] = useState(false);
  const all = CHANNEL_IDS;
  async function go() {
    setBusy(true);
    try {
      const c = await apiFetch<{ id: string }>("/api/campaigns", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, source_board_id: boardId, name, brief, channels }) });
      router.push(`/w/${ws.slug}/campaigns/${c.id}`);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Make a campaign from this moodboard" description="We’ll generate 12 options in your brand style, you pick favourites, and we expand them to every size.">
        <div className="grid gap-3">
          <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="Campaign name" />
          <Textarea data-testid="campaign-brief" value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="Summer launch of our cold brew — playful, sunny, outdoors" aria-label="Brief" />
          <div className="flex flex-wrap gap-2">
            {all.map((c) => (
              <label key={c} className="flex items-center gap-1 text-sm">
                <input type="checkbox" checked={channels.includes(c)} onChange={(e) => setChannels((s) => (e.target.checked ? [...s, c] : s.filter((x) => x !== c)))} data-testid={`channel-${c}`} /> {CHANNELS[c].label}
              </label>
            ))}
          </div>
          <div className="flex justify-end"><Button onClick={go} loading={busy} disabled={brief.trim().length < 5 || channels.length === 0} data-testid="create-campaign">Create campaign</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
