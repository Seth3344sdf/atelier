"use client";
import "tldraw/tldraw.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { createShapeId, Tldraw, useEditor, useValue, type Editor, type TLShapeId } from "tldraw";
import { createClient, type RealtimeChannel } from "@supabase/supabase-js";
import { getAssetUrls } from "@tldraw/assets/selfHosted";
import { ArrowLeft, Frame, Grid3x3, LayoutDashboard, Lightbulb, Lock, Megaphone, MessageSquare, PanelLeft, Palette, Search, Sparkles, StickyNote, Tag, Wand2 } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ErrorState, Input, Spinner, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { ApiError, apiFetch, cn } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { findFreeSpot, fitBox, gridLayout } from "@/lib/board-layout";
import { SIZE_PRESETS, CHANNELS, CHANNEL_IDS, type ChannelId } from "@atelier/shared";
import { useBoardAssets, type BoardAsset } from "./asset-store";
import { NOTE_COLORS, shapeUtils, type ImageCardShape, type NoteShape, type SlotShape } from "./shapes";
import { occupied, placeImages } from "./placement";
import { addNote as addNoteAt, arrangeShapes, frameShapes, imageShapes, noteSize, pullSwatches } from "./board-actions";
import { AssistantPanel } from "./assistant-panel";
import { BoardGrid } from "./board-grid";
import { BoardMenu } from "./board-menu";
import { openThreads, useBoardSocial } from "./board-social";
import { CommentsPanel } from "./comments-panel";
import { ForThisBoard } from "./for-this-board";
import { IdeasPanel } from "./ideas-panel";
import { SelectionBar } from "./selection-bar";
import { focusAsset } from "./board-actions";
import { DirectorButton } from "@/components/director/director-panel";

type View = "canvas" | "grid";
type Side = "ideas" | "comments" | null;
type SaveState = "saved" | "dirty" | "saving" | "error" | "conflict";

interface BoardResponse {
  board: {
    id: string; workspace_id: string; name: string; is_moodboard: boolean; is_template: boolean; tldraw_snapshot: Record<string, unknown> | null; updated_at: string;
    visibility: "workspace" | "private"; view_mode: View; archived_at: string | null; revision: number; created_by: string | null; cover_asset_id: string | null;
  };
  pending: { id: string; asset_id: string }[];
  pending_notes?: { id: string; note: string }[];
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


export function BoardEditor({ boardId }: { boardId: string }) {
  const ws = useWorkspace();
  const add = useBoardAssets((s) => s.add);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [saveState, setSaveStateRaw] = useState<SaveState>("saved");
  const saveStateRef = useRef<SaveState>("saved");
  const setSaveState = useCallback((next: SaveState | ((s: SaveState) => SaveState)) => {
    setSaveStateRaw((s) => {
      const v = typeof next === "function" ? next(s) : next;
      saveStateRef.current = v;
      return v;
    });
  }, []);
  const [view, setViewState] = useState<View>("canvas");
  const [side, setSide] = useState<Side>(null);
  const [commentFocus, setCommentFocus] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  // Board facts that change from the menu, kept here so the canvas never reloads for them.
  const [meta, setMeta] = useState<{ visibility: "workspace" | "private"; archived_at: string | null; cover_asset_id: string | null } | null>(null);
  const social = useBoardSocial(boardId);
  const [panelOpen, setPanelOpen] = useState(true);
  // The assistant stays as the user left it, across boards.
  const [assistantOpen, setAssistantOpenState] = useState(true);
  useEffect(() => {
    try {
      const saved = localStorage.getItem("atelier:assistant-open");
      // Unless the user chose, open it only where the canvas keeps room to work beside two panels.
      if (saved === "0" || (saved === null && window.innerWidth < 1400)) setAssistantOpenState(false);
    } catch {
      // storage unavailable: default open
    }
  }, []);
  const setAssistantOpen = useCallback((next: boolean | ((v: boolean) => boolean)) => {
    setAssistantOpenState((v) => {
      const value = typeof next === "function" ? next(v) : next;
      try {
        localStorage.setItem("atelier:assistant-open", value ? "1" : "0");
      } catch {
        // ignore
      }
      return value;
    });
  }, []);
  const toggleAssistant = useCallback(() => setAssistantOpen((v) => !v), [setAssistantOpen]);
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
  const loadedBoard = q.data?.board;
  useEffect(() => {
    if (!loadedBoard) return;
    setMeta((m) => m ?? { visibility: loadedBoard.visibility, archived_at: loadedBoard.archived_at, cover_asset_id: loadedBoard.cover_asset_id });
    // The view is remembered on the board; someone who cannot edit it keeps their own choice in this browser.
    let v: View = loadedBoard.view_mode;
    try {
      const own = localStorage.getItem(`atelier:board-view:${loadedBoard.id}`);
      if (own === "canvas" || own === "grid") v = own;
    } catch {
      // storage unavailable
    }
    setViewState(v);
  }, [loadedBoard?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const setView = useCallback((v: View) => {
    setViewState(v);
    try {
      localStorage.setItem(`atelier:board-view:${boardId}`, v);
    } catch {
      // ignore
    }
    if (!readonly) void apiFetch(`/api/boards/${boardId}`, { method: "PATCH", body: JSON.stringify({ view_mode: v }) }).catch(() => undefined);
  }, [boardId, readonly]);
  const openComments = useCallback((focus: string | null) => {
    setCommentFocus(focus);
    setSide("comments");
  }, []);

  // ---- autosave -----------------------------------------------------------
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempts = useRef(0);
  /** The server revision this browser last loaded or saved: a save against an older one is refused, never overwritten. */
  const revision = useRef<number | null>(null);
  // One save at a time: two overlapping saves from this tab would name the same revision and the
  // second would look like a conflict with ourselves. A save asked for meanwhile runs right after.
  const inFlight = useRef(false);
  const again = useRef(false);
  const save = useCallback(async (opts: { force?: boolean } = {}) => {
    if (!editor || readonly) return;
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = null;
    setSaveState("saving");
    try {
      const r = await apiFetch<{ revision: number }>(`/api/boards/${boardId}`, {
        method: "PUT",
        body: JSON.stringify({ snapshot: editor.getSnapshot().document, items: deriveItems(editor), materialized: materialized.current, ...(revision.current === null ? {} : { base_revision: revision.current }), force: Boolean(opts.force) }),
      });
      revision.current = r.revision;
      attempts.current = 0;
      materialized.current = [];
      setSaveState((s) => (s === "saving" ? "saved" : s));
    } catch (e) {
      if (e instanceof ApiError && e.code === "board_conflict") {
        again.current = false;
        setSaveState("conflict");
        return;
      }
      // The unsaved board stays in this tab. Network trouble and server errors are retried with a growing pause.
      setSaveState("error");
      const transient = !(e instanceof ApiError) || e.status >= 500 || e.status === 429;
      if (attempts.current === 0) toast.error(transient ? "Could not save. Your changes are kept in this tab and we will keep trying." : e);
      attempts.current += 1;
      if (transient) retryTimer.current = setTimeout(() => void save(), Math.min(30_000, 2000 * 2 ** (attempts.current - 1)));
    } finally {
      inFlight.current = false;
      if (again.current) {
        again.current = false;
        void save();
      }
    }
  }, [editor, boardId, readonly, setSaveState]);
  useEffect(() => () => {
    if (retryTimer.current) clearTimeout(retryTimer.current);
  }, []);

  /** After a conflict: take the newer board from the server, dropping this tab's unsaved changes. */
  const loadLatest = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setEditor(null);
    await q.refetch();
    setReload((n) => n + 1);
    setSaveState("saved");
  }, [q, setSaveState]);

  useEffect(() => {
    if (!editor || readonly) return;
    const unlisten = editor.store.listen(
      () => {
        setSaveState("dirty");
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          timer.current = null;
          void save();
        }, 1000);
      },
      { source: "user", scope: "document" },
    );
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (timer.current) {
        void save();
        e.preventDefault();
      } else if (saveStateRef.current === "error" || saveStateRef.current === "conflict") e.preventDefault();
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
  }, [editor, save, readonly, setSaveState]);

  // Placed queued items on mount: persist them now (the store listener wasn't attached yet).
  useEffect(() => {
    if (!editor || readonly || materialized.current.length === 0) return;
    setSaveState("dirty");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void save();
    }, 300);
  }, [editor, save, readonly, setSaveState]);

  const onMount = useCallback(
    (ed: Editor) => {
      const data = q.data!;
      revision.current = data.board.revision;
      // The canvas matches the room; alignment guides on while dragging (Ctrl/⌘ while dragging turns them off).
      ed.user.updateUserPreferences({ colorScheme: "dark", isSnapMode: true });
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
          { originX: bounds ? bounds.maxX + 80 : 0, originY: bounds ? bounds.minY : 0, columns: 4, cell: 240, gap: 20 },
        );
        if (placed.length) {
          ed.createShapes<ImageCardShape>(placed.map((p) => ({ id: createShapeId(), type: "atelier-image", x: p.x, y: p.y, props: { assetId: p.id, w: p.w, h: p.h } })));
        }
        materialized.current = data.pending.map((p) => p.id);
      }
      const notes = data.pending_notes ?? [];
      if (notes.length && !readonly) {
        const written = new Set(ed.getCurrentPageShapes().filter((s) => s.type === "atelier-note").map((s) => (s as NoteShape).props.text));
        for (const n of notes.filter((x) => !written.has(x.note))) {
          const { w, h } = noteSize(n.note);
          const b = ed.getCurrentPageBounds();
          const at = findFreeSpot(occupied(ed), w, h, b ? { x: b.maxX + 40 + w / 2, y: b.minY + h / 2 } : { x: w / 2, y: h / 2 });
          ed.createShape<NoteShape>({ id: createShapeId(), type: "atelier-note", x: at.x, y: at.y, props: { w, h, text: n.note, color: NOTE_COLORS[0]! } });
        }
        materialized.current = [...materialized.current, ...notes.map((x) => x.id)];
      }
      // Dropped/pasted files are uploaded to the library (never embedded as data URLs).
      ed.registerExternalContentHandler("files", async ({ files, point }) => {
        const images = files.filter((f) => f.type.startsWith("image/"));
        if (!images.length) return;
        const fd = new FormData();
        fd.set("workspace_id", ws.id);
        fd.set("kind", "inspiration");
        const batch = images.slice(0, 20);
        for (const f of batch) fd.append("files", f);
        if (files.length > batch.length) toast.info(`Adding the first ${batch.length} images; drop the rest in another go.`);
        toast.info(`Uploading ${batch.length} image${batch.length > 1 ? "s" : ""} to your library…`);
        try {
          const r = await apiFetch<{ results: { id?: string; error?: string }[] }>("/api/upload", { method: "POST", body: fd });
          const failed = r.results.filter((x) => x.error);
          if (failed.length) toast.error(`${failed.length} file${failed.length > 1 ? "s" : ""} couldn't be added: ${failed[0]!.error}`);
          const ids = r.results.map((x) => x.id).filter((x): x is string => Boolean(x));
          const fresh = await Promise.all(ids.map((id) => apiFetch<BoardAsset>(`/api/assets/${id}`)));
          useBoardAssets.getState().add(fresh);
          // Centred on the drop point, as a tidy grid rather than a pile.
          placeImages(ed, fresh.map((a) => ({ assetId: a.id, width: a.width, height: a.height })), { at: point, exact: Boolean(point), select: true });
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

  const board = { ...q.data.board, ...(meta ?? {}) };
  const threadCount = Object.values(openThreads(social.social)).reduce((a, b) => a + b, 0);
  const setCover = (assetId: string) => {
    const next = meta?.cover_asset_id === assetId ? null : assetId;
    setMeta((m) => (m ? { ...m, cover_asset_id: next } : m));
    void apiFetch(`/api/boards/${boardId}`, { method: "PATCH", body: JSON.stringify({ cover_asset_id: next }) })
      .then(() => toast.success(next ? "This image is now the board's cover" : "Cover cleared: the first images are used"))
      .catch((e) => toast.error(e));
  };

  return (
    <div className="flex h-full flex-col">
      <BoardToolbar
        board={board}
        editor={editor}
        readonly={readonly}
        saveState={saveState}
        onRetrySave={() => void save()}
        panelOpen={panelOpen}
        onTogglePanel={() => setPanelOpen((v) => !v)}
        assistantOpen={assistantOpen && side === null}
        onToggleAssistant={() => { if (side !== null) { setSide(null); setAssistantOpen(true); } else toggleAssistant(); }}
        view={view}
        onView={setView}
        side={side}
        onSide={(next) => { if (next === "comments") setCommentFocus(null); setSide((cur) => (cur === next ? null : next)); }}
        threadCount={threadCount}
        onMeta={(patch) => setMeta((m) => (m ? { ...m, ...patch } : m))}
      />
      <div className="relative flex min-h-0 flex-1">
        {panelOpen && !readonly && view === "canvas" && <LibraryPanel editor={editor} />}
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            className="relative min-h-0 min-w-0 flex-1"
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
              placeImages(editor, [{ assetId: a.id, width: a.width, height: a.height }], { at: p, exact: true, select: true });
            }}
          >
            <Tldraw
              key={reload}
              shapeUtils={shapeUtils}
              onMount={onMount}
              licenseKey={process.env.NEXT_PUBLIC_TLDRAW_LICENSE_KEY}
              assetUrls={TLDRAW_ASSETS}
              components={{ PageMenu: null, InFrontOfTheCanvas: () => <><EmptyHint readonly={readonly} /><Presence boardId={boardId} /></> }}
            />
            {view === "grid" && editor && (
              <div className="absolute inset-0 z-[350] bg-background">
                <BoardGrid
                  editor={editor}
                  social={social.social}
                  readonly={readonly}
                  onOpen={(id) => {
                    setView("canvas");
                    const b = editor.getShapePageBounds(id);
                    editor.select(id);
                    if (b) editor.zoomToBounds(b, { inset: 160, animation: { duration: 380 } });
                  }}
                  onVote={(a) => void social.vote(a)}
                  onComment={(a) => openComments(a)}
                />
              </div>
            )}
            {editor && <SelectionBar editor={editor} readonly={readonly} social={social.social} coverId={board.cover_asset_id} onVote={(a) => void social.vote(a)} onComment={(a) => openComments(a)} onSetCover={setCover} />}
          </div>
          {editor && <ForThisBoard editor={editor} boardId={boardId} readonly={readonly} />}
        </div>
        {assistantOpen && side === null && !readonly && editor && <AssistantPanel editor={editor} boardId={boardId} onClose={() => setAssistantOpen(false)} />}
        {side === "ideas" && editor && <IdeasPanel editor={editor} boardId={boardId} boardName={board.name} readonly={readonly} onClose={() => setSide(null)} />}
        {side === "comments" && (
          <CommentsPanel
            boardId={boardId}
            social={social.social}
            loading={social.isLoading}
            error={social.error}
            focus={commentFocus}
            onFocus={setCommentFocus}
            onChanged={() => void social.refresh()}
            onClose={() => setSide(null)}
            onShowImage={(a) => { if (editor) { setView("canvas"); focusAsset(editor, a); } }}
          />
        )}
      </div>
      <Dialog open={saveState === "conflict"} onOpenChange={() => undefined}>
        <DialogContent title="This board changed somewhere else" description="Someone else, or you in another tab, saved a newer version while you were working. Nothing has been overwritten.">
          <div className="grid gap-3 text-sm" data-testid="conflict-dialog">
            <p className="text-muted-foreground">Choose which version to keep. The other one is replaced.</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => void loadLatest()} data-testid="conflict-load">Load the newer version</Button>
              <Button onClick={() => void save({ force: true })} data-testid="conflict-keep">Keep my version</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------
function BoardToolbar({ board, editor, readonly, saveState, onRetrySave, panelOpen, onTogglePanel, assistantOpen, onToggleAssistant, view, onView, side, onSide, threadCount, onMeta }: {
  board: BoardResponse["board"]; editor: Editor | null; readonly: boolean; saveState: SaveState; onRetrySave: () => void;
  panelOpen: boolean; onTogglePanel: () => void; assistantOpen: boolean; onToggleAssistant: () => void;
  view: View; onView: (v: View) => void; side: Side; onSide: (s: Exclude<Side, null>) => void; threadCount: number;
  onMeta: (patch: { visibility?: "workspace" | "private"; archived_at?: string | null }) => void;
}) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [genOpen, setGenOpen] = useState(false);
  const [campaignOpen, setCampaignOpen] = useState(false);
  const [name, setName] = useState(board.name);
  const selectionCount = useValue("sel", () => editor?.getSelectedShapeIds().length ?? 0, [editor]);

  const addNote = useCallback(() => {
    if (editor) addNoteAt(editor, "", { edit: true });
  }, [editor]);

  const swatches = useCallback(() => {
    if (!editor) return;
    if (!pullSwatches(editor)) toast.info("Select one or more images to pull swatches from");
  }, [editor]);

  const frame = useCallback(() => {
    if (!editor) return;
    const id = frameShapes(editor, editor.getSelectedShapeIds());
    if (!id) return toast.info("Select the shapes to group into a frame");
    editor.select(id);
  }, [editor]);

  const arrange = useCallback(
    (mode: "grid" | "masonry") => {
      if (editor) arrangeShapes(editor, mode);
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
      const map: Record<string, () => void> = { KeyN: addNote, KeyF: frame, KeyG: () => arrange("grid"), KeyM: () => arrange("masonry"), KeyS: swatches, KeyT: () => void tag(), KeyI: () => setGenOpen(true), KeyA: onToggleAssistant };
      if (map[k]) {
        e.preventDefault();
        map[k]!();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editor, readonly, addNote, frame, arrange, swatches, tag, onToggleAssistant]);

  async function rename() {
    if (name.trim() && name !== board.name) await apiFetch(`/api/boards/${board.id}`, { method: "PATCH", body: JSON.stringify({ name: name.trim() }) }).catch((e) => toast.error(e));
  }

  return (
    <div className="flex flex-wrap items-center gap-1 border-b bg-white px-3 py-2">
      <Link href={`/w/${ws.slug}/boards`} className="rounded p-1.5 hover:bg-muted" aria-label="Back to boards"><ArrowLeft className="size-4" /></Link>
      <input aria-label="Board name" className="w-80 max-w-full truncate rounded px-2 py-1 font-serif text-[22px] leading-tight hover:bg-muted/60 focus:bg-muted/60" value={name} disabled={readonly} onChange={(e) => setName(e.target.value)} onBlur={rename} />
      <span className="mr-2 text-xs text-muted-foreground" data-testid="save-state">
        {readonly ? "View only" : saveState === "saving" ? "Saving…" : saveState === "dirty" ? "Unsaved changes" : saveState === "conflict" ? "Not saved: newer version exists" : saveState === "error" ? "Not saved. Your changes are kept here." : "Saved"}
      </span>
      {saveState === "error" && !readonly && <button type="button" onClick={onRetrySave} className="mr-2 rounded border border-danger/50 px-2 py-0.5 text-xs text-danger hover:bg-danger/10" data-testid="save-retry">Retry now</button>}
      {board.visibility === "private" && <span className="mr-2 flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground" data-testid="board-private-badge" title="Only you can see this board"><Lock className="size-3" /> Only me</span>}
      <div className="mr-2 flex rounded-md border border-border p-0.5 text-xs" role="group" aria-label="View">
        {(["canvas", "grid"] as const).map((v) => (
          <button key={v} type="button" aria-pressed={view === v} onClick={() => onView(v)} data-testid={`view-${v}`}
            className={cn("rounded px-2.5 py-1 transition-colors", view === v ? "bg-ink/[0.1] text-ink" : "text-muted-foreground hover:text-ink")}>
            {v === "canvas" ? "Canvas" : "Grid"}
          </button>
        ))}
      </div>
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
            <button type="button" onClick={onToggleAssistant} aria-pressed={assistantOpen} data-testid="toggle-assistant" title="Assistant (Alt+A)"
              className={cn("flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors", assistantOpen ? "border-ink/30 bg-ink/[0.07] text-ink" : "border-border text-muted-foreground hover:text-ink")}>
              <Sparkles className="size-3.5" /> Assistant
            </button>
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
            {board.is_moodboard && <Button size="sm" variant="outline" onClick={() => setCampaignOpen(true)} data-testid="make-campaign"><Megaphone /> Make campaign</Button>}
          </div>
        </>
      )}
      <div className={cn("flex items-center gap-2", readonly ? "ml-auto" : "ml-2")}>
        <button type="button" onClick={() => onSide("ideas")} aria-pressed={side === "ideas"} data-testid="toggle-ideas"
          className={cn("flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors", side === "ideas" ? "border-ink/30 bg-ink/[0.07] text-ink" : "border-border text-muted-foreground hover:text-ink")}>
          <Lightbulb className="size-3.5" /> Ideas
        </button>
        <button type="button" onClick={() => onSide("comments")} aria-pressed={side === "comments"} data-testid="toggle-comments" aria-label={`Comments, ${threadCount} open`}
          className={cn("flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors", side === "comments" ? "border-ink/30 bg-ink/[0.07] text-ink" : "border-border text-muted-foreground hover:text-ink")}>
          <MessageSquare className="size-3.5" /> {threadCount > 0 ? threadCount : "Comments"}
        </button>
        {!readonly && <DirectorButton boardId={board.id} label="Director" />}
        {!readonly && (
          <Button size="sm" variant="accent" asChild data-testid="create-from-board">
            <Link href={`/w/${ws.slug}/studio?board=${board.id}`} title="Open Create with this board's images as references"><Wand2 /> Create from board</Link>
          </Button>
        )}
        <BoardMenu board={board} readonly={readonly} onChanged={onMeta} />
      </div>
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

  function add(a: BoardAsset) {
    if (!editor) return;
    useBoardAssets.getState().add([a]);
    placeImages(editor, [{ assetId: a.id, width: a.width, height: a.height }], { select: true });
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
        {items.map((a) => (
          <button
            key={a.id}
            type="button"
            draggable
            data-testid="panel-asset"
            aria-label={`Add ${a.caption ?? "image"} to the board`}
            title="Drag onto the board, or double-click (Enter) to add it"
            onDragStart={(e) => {
              e.dataTransfer.setData(ASSET_MIME, JSON.stringify(a));
              e.dataTransfer.effectAllowed = "copy";
              const img = e.currentTarget.querySelector("img");
              if (img) e.dataTransfer.setDragImage(img, img.width / 2, img.height / 2);
            }}
            onDoubleClick={() => add(a)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(a); } }}
            className="group relative aspect-square w-full cursor-grab overflow-hidden rounded border border-border transition-[border-color,transform] duration-150 hover:border-ink/40 active:cursor-grabbing active:scale-[0.97]"
          >
            <img src={a.thumb_url} alt="" draggable={false} loading="lazy" className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]" />
          </button>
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
// Empty board: how to start, and how to move around.
// ---------------------------------------------------------------------------
function EmptyHint({ readonly }: { readonly: boolean }) {
  const editor = useEditor();
  const empty = useValue("empty", () => editor.getCurrentPageShapeIds().size === 0, [editor]);
  if (!empty) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-[200] grid place-items-center p-8" data-testid="board-empty-hint">
      <div className="max-w-md text-center">
        <p className="font-serif text-[30px] leading-tight text-ink">{readonly ? "Nothing on this board yet" : "Start your board"}</p>
        {!readonly && (
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            Drag images in from the library, drop files from your computer, or ask the assistant to pull a starting set together.
          </p>
        )}
        <p className="eyebrow mt-5 text-muted-foreground">Scroll to pan · Pinch or ⌘/Ctrl + scroll to zoom · Space + drag to move</p>
      </div>
    </div>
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
