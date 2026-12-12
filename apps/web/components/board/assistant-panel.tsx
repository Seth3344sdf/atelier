"use client";
/**
 * The board assistant: a chat beside the canvas. Claude reads the board and edits it; images
 * dropped, pasted or attached here are saved to the library and shown to Claude. Quick actions
 * underneath work instantly, without AI.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { type Editor, type TLShapeId } from "tldraw";
import { ArrowUp, Frame, Grid3x3, ImagePlus, Images, Palette, Rainbow, Shapes, Sparkles, Undo2, X } from "lucide-react";
import { apiFetch, cn } from "@/lib/utils";
import { toast } from "@/components/ui/toast";
import { useWorkspace } from "@/components/shell/workspace-context";
import { useBoardAssets, type BoardAsset } from "./asset-store";
import {
  addNote, addSwatches, arrangeShapes, coversOthers, frameShapes, groupPlacer, imageShapes, organiseInto, placeGenerationSlots, placeImages, pullSwatches, sortByColour,
} from "./board-actions";
import type { ImageCardShape } from "./shapes";

const ASSET_MIME = "application/x-atelier-asset";

type Action =
  | { kind: "arrange"; shape_ids: string[]; layout: "grid" | "masonry" | "row" | "column" }
  | { kind: "frame"; shape_ids: string[]; name: string }
  | { kind: "note"; text: string; near_shape_id: string }
  | { kind: "swatches"; hexes: string[]; near_shape_id: string }
  | { kind: "add_images"; asset_ids: string[]; near_shape_id: string }
  | { kind: "delete"; shape_ids: string[] }
  | { kind: "select"; shape_ids: string[] }
  | { kind: "zoom_to"; shape_ids: string[] }
  | { kind: "place_generation"; generation_id: string; width: number; height: number; count: number; prompt: string; near_shape_id: string };

interface Attachment { id: string; thumb_url: string }
interface Msg {
  id: string;
  role: "user" | "assistant";
  text: string;
  attachments: Attachment[];
  /** What the assistant changed, in a few words. */
  did?: string[];
  error?: boolean;
}

const EXAMPLES = [
  "Sort everything by colour",
  "Group these by mood and name the groups",
  "Find more images like the selected one",
  "Write a note with the palette and mood of this board",
];

/** The board as the assistant reads it: every shape, compact. */
function boardState(editor: Editor) {
  const assets = useBoardAssets.getState().assets;
  const type = (t: string) => (t === "atelier-image" ? "image" : t === "atelier-note" ? "note" : t === "atelier-swatch" ? "swatch" : t === "frame" ? "frame" : t === "atelier-slot" ? "slot" : "other");
  const shapes = editor.getCurrentPageShapesSorted().slice(0, 400).map((s) => {
    const b = editor.getShapePageBounds(s.id)!;
    const props = s.props as { assetId?: string; text?: string; name?: string; hex?: string };
    const a = props.assetId ? assets[props.assetId] : undefined;
    return {
      id: s.id,
      type: type(s.type),
      x: b.minX, y: b.minY, w: b.width, h: b.height,
      parent: s.parentId.startsWith("shape:") ? s.parentId : "",
      asset_id: props.assetId ?? "",
      caption: (a?.caption ?? "").slice(0, 200),
      colors: (a?.palette ?? []).slice(0, 3).map((p) => p.hex),
      tags: (a?.tags ?? []).slice(0, 6),
      text: (props.text ?? props.name ?? props.hex ?? "").slice(0, 300),
    };
  });
  const v = editor.getViewportPageBounds();
  return { shapes, selection: editor.getSelectedShapeIds(), viewport: { x: v.minX, y: v.minY, w: v.width, h: v.height } };
}

/** Apply Claude's edits to the canvas as one undo step; returns a short list of what changed. */
function applyActions(editor: Editor, actions: Action[]): string[] {
  const did: string[] = [];
  const ids = (xs: string[]) => xs.filter((id) => editor.getShape(id as TLShapeId)) as TLShapeId[];
  const near = (id: string) => (id && editor.getShape(id as TLShapeId) ? (id as TLShapeId) : null);
  const existing = new Set(editor.getCurrentPageShapeIds());
  const touched = new Set<TLShapeId>();
  let focus = false;
  editor.markHistoryStoppingPoint("assistant");
  // Several arranges in one reply mean regrouping: lay the groups out side by side, not on top of each other.
  const arranges = actions.filter((a): a is Extract<Action, { kind: "arrange" }> => a.kind === "arrange");
  // Several frames in one reply are groups too, however Claude arranged them first: gather each
  // frame's members into a compact block so frames never overlap or cover other images.
  const frames = actions.filter((a): a is Extract<Action, { kind: "frame" }> => a.kind === "frame" && ids(a.shape_ids).length > 0);
  const framed = new Set(frames.flatMap((a) => ids(a.shape_ids)));
  const frameMode = frames.length > 1;
  const layoutOf = (list: TLShapeId[]) => arranges.find((a) => list.some((id) => a.shape_ids.includes(id)))?.layout ?? "grid";
  const placer = frameMode ? groupPlacer(editor, [...framed]) : arranges.length > 1 ? groupPlacer(editor, arranges.flatMap((a) => ids(a.shape_ids))) : null;
  for (const a of actions) {
    switch (a.kind) {
      case "arrange": {
        // In frame mode the frames below lay out their own members.
        const list = ids(a.shape_ids).filter((id) => !(frameMode && framed.has(id)));
        list.forEach((id) => touched.add(id));
        const n = frameMode ? arrangeShapes(editor, a.layout, { ids: list, animate: false, mark: false })
          : placer ? placer.place(list, a.layout) : arrangeShapes(editor, a.layout, { ids: list, animate: false, mark: false });
        if (n) did.push(`arranged ${n} in a ${a.layout}`);
        break;
      }
      case "frame": {
        const list = ids(a.shape_ids);
        list.forEach((id) => touched.add(id));
        if (frameMode) placer!.place(list, layoutOf(list));
        else if (coversOthers(editor, list)) groupPlacer(editor, list).place(list, layoutOf(list));
        const f = frameShapes(editor, list, a.name, { mark: false });
        if (f) did.push(`framed “${a.name}”`);
        break;
      }
      case "note":
        addNote(editor, a.text, { near: near(a.near_shape_id), mark: false });
        did.push("added a note");
        break;
      case "swatches":
        addSwatches(editor, a.hexes, { near: near(a.near_shape_id), mark: false });
        did.push(`added ${a.hexes.length} swatches`);
        break;
      case "add_images": {
        const assets = useBoardAssets.getState().assets;
        const items = a.asset_ids.flatMap((id) => (assets[id] ? [{ assetId: id, width: assets[id]!.width, height: assets[id]!.height }] : []));
        const nb = near(a.near_shape_id) ? editor.getShapePageBounds(near(a.near_shape_id)!) : null;
        placeImages(editor, items, { at: nb ? { x: nb.maxX + 300, y: nb.center.y } : undefined, mark: false });
        if (items.length) did.push(`added ${items.length} image${items.length > 1 ? "s" : ""}`);
        break;
      }
      case "delete": {
        const list = ids(a.shape_ids);
        editor.deleteShapes(list);
        if (list.length) did.push(`removed ${list.length}`);
        break;
      }
      case "select":
        editor.select(...ids(a.shape_ids));
        break;
      case "zoom_to":
        ids(a.shape_ids).forEach((id) => { touched.add(id); focus = true; });
        break;
      case "place_generation":
        placeGenerationSlots(editor, { id: a.generation_id, width: a.width, height: a.height, count: a.count, prompt: a.prompt }, near(a.near_shape_id), { mark: false });
        did.push(`started ${a.count} new image${a.count > 1 ? "s" : ""}`);
        break;
    }
  }
  // Show everything that changed, plus whatever Claude asked to show. Without a zoom_to, only move
  // when something landed off-screen, and zoom out no further than needed (never in).
  editor.getCurrentPageShapeIds().forEach((id) => { if (!existing.has(id)) touched.add(id); });
  const boxes = [...touched].flatMap((id) => (editor.getShape(id) ? [editor.getShapePageBounds(id)!] : []));
  if (boxes.length) {
    const minX = Math.min(...boxes.map((b) => b.minX)), minY = Math.min(...boxes.map((b) => b.minY));
    const maxX = Math.max(...boxes.map((b) => b.maxX)), maxY = Math.max(...boxes.map((b) => b.maxY));
    const v = editor.getViewportPageBounds();
    const offscreen = minX < v.minX || minY < v.minY || maxX > v.maxX || maxY > v.maxY;
    if (focus || offscreen) {
      editor.zoomToBounds({ x: minX, y: minY, w: maxX - minX, h: maxY - minY }, {
        inset: 64, animation: { duration: 420 }, ...(focus ? {} : { targetZoom: editor.getZoomLevel() }),
      });
    }
  }
  return did;
}

export function AssistantPanel({ editor, boardId, onClose }: { editor: Editor; boardId: string; onClose: () => void }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const key = `atelier:assistant:${boardId}`;
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [attached, setAttached] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const [lastUndoable, setLastUndoable] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // The conversation is a convenience kept in this browser only.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved) setMsgs((JSON.parse(saved) as Msg[]).slice(-30));
    } catch {
      // storage unavailable: start fresh
    }
  }, [key]);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(msgs.slice(-30)));
    } catch {
      // ignore
    }
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [msgs, key]);

  const upload = useCallback(async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith("image/")).slice(0, 8);
    if (!images.length) return toast.info("Only images can be attached");
    setUploading((n) => n + images.length);
    try {
      const fd = new FormData();
      fd.set("workspace_id", ws.id);
      fd.set("kind", "inspiration");
      for (const f of images) fd.append("files", f);
      const r = await apiFetch<{ results: { id?: string; error?: string }[] }>("/api/upload", { method: "POST", body: fd });
      const bad = r.results.find((x) => x.error);
      if (bad) toast.error(bad.error!);
      const fresh = await Promise.all(r.results.flatMap((x) => (x.id ? [apiFetch<BoardAsset>(`/api/assets/${x.id}`)] : [])));
      useBoardAssets.getState().add(fresh);
      setAttached((a) => [...a, ...fresh.map((f) => ({ id: f.id, thumb_url: f.thumb_url }))].slice(0, 8));
      void qc.invalidateQueries({ queryKey: ["assets", ws.id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setUploading((n) => Math.max(0, n - images.length));
    }
  }, [ws.id, qc]);

  async function send(override?: string) {
    const body = (override ?? text).trim();
    if ((!body && !attached.length) || busy) return;
    const user: Msg = { id: crypto.randomUUID(), role: "user", text: body, attachments: attached };
    const next = [...msgs, user];
    setMsgs(next);
    setText("");
    setAttached([]);
    setBusy(true);
    try {
      const r = await apiFetch<{ reply: string; actions: Action[]; assets: BoardAsset[]; credits_used: number }>(`/api/boards/${boardId}/assistant`, {
        method: "POST",
        body: JSON.stringify({
          messages: next.filter((m) => !m.error).slice(-12).map((m) => ({ role: m.role, text: m.text || "(images attached)", attachments: m.attachments.map((x) => x.id) })),
          board: boardState(editor),
        }),
      });
      useBoardAssets.getState().add(r.assets);
      const did = r.actions.length ? applyActions(editor, r.actions) : [];
      const id = crypto.randomUUID();
      setMsgs((m) => [...m, { id, role: "assistant", text: r.reply, attachments: [], did }]);
      setLastUndoable(did.length ? id : null);
      if (r.credits_used) void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
    } catch (e) {
      setMsgs((m) => [...m, { id: crypto.randomUUID(), role: "assistant", text: e instanceof Error ? e.message : "Something went wrong. Try again.", attachments: [], error: true }]);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  }

  // Quick actions: instant, no AI.
  async function moreLikeThis() {
    const sel = imageShapes(editor);
    const first = sel[0] as ImageCardShape | undefined;
    if (!first) return toast.info("Select an image first");
    try {
      const r = await apiFetch<{ items: BoardAsset[] }>(`/api/assets/similar?workspace_id=${ws.id}&asset_id=${first.props.assetId}&k=12`);
      const onBoard = new Set(editor.getCurrentPageShapes().filter((s) => s.type === "atelier-image").map((s) => (s as ImageCardShape).props.assetId));
      const pick = r.items.filter((a) => !onBoard.has(a.id)).slice(0, 6);
      if (!pick.length) return toast.info("Nothing else in your library looks like this yet");
      useBoardAssets.getState().add(pick);
      const b = editor.getShapePageBounds(first.id)!;
      placeImages(editor, pick.map((a) => ({ assetId: a.id, width: a.width, height: a.height })), { at: { x: b.maxX + 320, y: b.center.y }, select: true });
    } catch (e) {
      toast.error(e);
    }
  }
  // One click: group by visual similarity and name the groups (Claude when available, clustering otherwise).
  const [organising, setOrganising] = useState(false);
  async function organise() {
    if (organising) return;
    setOrganising(true);
    try {
      const r = await apiFetch<{ groups: { name: string; ids: string[] }[]; source: "claude" | "local"; enough: boolean; sample: number }>(`/api/boards/${boardId}/ideas`, { method: "POST", body: JSON.stringify({ kind: "organise" }) });
      if (!r.enough) return void toast.info(`Organise needs at least 4 analysed images (this board has ${r.sample})`);
      const made = organiseInto(editor, r.groups);
      toast.success(`${made} group${made === 1 ? "" : "s"}: ${r.groups.map((g) => g.name).join(", ")}. ${r.source === "claude" ? "Named by Claude." : "Basic grouping, made without AI."} Undo with Ctrl/⌘ + Z.`);
    } catch (e) {
      toast.error(e);
    } finally {
      setOrganising(false);
    }
  }
  const quick = [
    { label: organising ? "Organising…" : "Organise", icon: Shapes, run: () => void organise() },
    { label: "Tidy", icon: Grid3x3, run: () => { if (!arrangeShapes(editor, "grid")) toast.info("Nothing to tidy yet"); } },
    { label: "Sort by colour", icon: Rainbow, run: () => { if (!sortByColour(editor)) toast.info("Add a few images first"); } },
    { label: "Frame", icon: Frame, run: () => { const f = frameShapes(editor, editor.getSelectedShapeIds()); if (f) editor.select(f); else toast.info("Select what to frame"); } },
    { label: "Swatches", icon: Palette, run: () => { if (!pullSwatches(editor)) toast.info("Select images to pull colours from"); } },
    { label: "More like this", icon: Images, run: () => void moreLikeThis() },
  ];

  return (
    <aside
      className={cn("relative flex w-[340px] shrink-0 flex-col border-l bg-white transition-colors", dragOver && "bg-ink/[0.04]")}
      aria-label="Assistant"
      data-testid="assistant-panel"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files") || e.dataTransfer.types.includes(ASSET_MIME)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
      onDrop={(e) => {
        setDragOver(false);
        const raw = e.dataTransfer.getData(ASSET_MIME);
        if (raw) {
          e.preventDefault();
          const a = JSON.parse(raw) as BoardAsset;
          useBoardAssets.getState().add([a]);
          setAttached((x) => (x.some((y) => y.id === a.id) ? x : [...x, { id: a.id, thumb_url: a.thumb_url }].slice(0, 8)));
          return;
        }
        if (e.dataTransfer.files.length) {
          e.preventDefault();
          void upload([...e.dataTransfer.files]);
        }
      }}
    >
      <div className="flex items-center justify-between border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-accent" />
          <h2 className="text-sm font-medium">Assistant</h2>
        </div>
        <button type="button" onClick={onClose} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-ink" aria-label="Close assistant"><X className="size-4" /></button>
      </div>

      <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4" data-testid="assistant-messages">
        {msgs.length === 0 && (
          <div className="space-y-3">
            <p className="font-serif text-[22px] leading-tight">What should we do with this board?</p>
            <p className="text-sm leading-relaxed text-muted-foreground">I can sort, group, frame, find more images like yours, write notes and make new images. Drop pictures here to show me what you mean.</p>
            <div className="grid gap-1.5 pt-1">
              {EXAMPLES.map((x) => (
                <button key={x} type="button" onClick={() => void send(x)} className="rounded-md border border-border px-3 py-2 text-left text-[13px] text-muted-foreground transition-colors hover:border-ink/30 hover:text-ink">{x}</button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m) => (
          <div key={m.id} className={cn("flex flex-col", m.role === "user" ? "items-end" : "items-start")}>
            {m.attachments.length > 0 && (
              <div className="mb-1 flex flex-wrap justify-end gap-1">
                {m.attachments.map((a) => <img key={a.id} src={a.thumb_url} alt="" className="size-12 rounded object-cover" />)}
              </div>
            )}
            {m.text && (
              <div className={cn("max-w-[92%] whitespace-pre-wrap rounded-lg px-3 py-2 text-[13px] leading-relaxed",
                m.role === "user" ? "bg-ink/[0.08] text-ink" : m.error ? "border border-danger/40 text-danger" : "border border-border text-ink")}>
                {m.text}
              </div>
            )}
            {m.did && m.did.length > 0 && (
              <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                <span>{m.did.join(" · ")}</span>
                {lastUndoable === m.id && (
                  <button type="button" className="flex items-center gap-1 underline underline-offset-2 hover:text-ink" onClick={() => { editor.undo(); setLastUndoable(null); }}>
                    <Undo2 className="size-3" /> Undo
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
        {busy && (
          <div className="flex items-center gap-2 text-[13px] text-muted-foreground" data-testid="assistant-busy">
            <span className="inline-flex gap-1">
              {[0, 1, 2].map((i) => <span key={i} className="size-1.5 animate-pulse rounded-full bg-ink/60" style={{ animationDelay: `${i * 160}ms` }} />)}
            </span>
            Looking at your board…
          </div>
        )}
      </div>

      <div className="border-t px-3 pb-3 pt-2">
        <div className="mb-2 flex flex-wrap gap-1" role="group" aria-label="Quick actions">
          {quick.map((q) => (
            <button key={q.label} type="button" onClick={q.run} data-testid={`quick-${q.label.toLowerCase().replace(/[^a-z]+/g, "-")}`} className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[12px] text-muted-foreground transition-colors hover:border-ink/30 hover:text-ink">
              <q.icon className="size-3.5" /> {q.label}
            </button>
          ))}
        </div>
        {(attached.length > 0 || uploading > 0) && (
          <div className="mb-2 flex flex-wrap gap-1.5" data-testid="assistant-attachments">
            {attached.map((a) => (
              <div key={a.id} className="relative">
                <img src={a.thumb_url} alt="Attached image" className="size-12 rounded object-cover" />
                <button type="button" aria-label="Remove attachment" onClick={() => setAttached((x) => x.filter((y) => y.id !== a.id))}
                  className="absolute -right-1 -top-1 rounded-full bg-black/70 p-0.5 text-paper"><X className="size-2.5" /></button>
              </div>
            ))}
            {uploading > 0 && <div className="grid size-12 place-items-center rounded border border-dashed border-ink/20 text-[10px] text-muted-foreground">Saving…</div>}
          </div>
        )}
        <div className={cn("rounded-lg border bg-background transition-colors focus-within:border-ink/40", dragOver ? "border-ink/40" : "border-border")}>
          <textarea
            ref={inputRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            onPaste={(e) => {
              const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
              if (files.length) {
                e.preventDefault();
                void upload(files);
              }
            }}
            rows={2}
            maxLength={4000}
            placeholder={dragOver ? "Drop to attach" : "Ask, or drop images here…"}
            aria-label="Message the assistant"
            data-testid="assistant-input"
            className="block w-full resize-none bg-transparent px-3 pt-2.5 text-[13px] leading-relaxed outline-none placeholder:text-muted-foreground"
          />
          <div className="flex items-center justify-between px-2 pb-2">
            <button type="button" onClick={() => fileRef.current?.click()} className="flex items-center gap-1 rounded px-1.5 py-1 text-[12px] text-muted-foreground hover:bg-muted hover:text-ink" aria-label="Attach images">
              <ImagePlus className="size-4" /> Attach
            </button>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = ""; }} />
            <button type="button" onClick={() => void send()} disabled={busy || (!text.trim() && !attached.length)} data-testid="assistant-send"
              className="grid size-7 place-items-center rounded-md bg-holo text-[#0a0a0c] transition-opacity disabled:opacity-40" aria-label="Send">
              <ArrowUp className="size-4" />
            </button>
          </div>
        </div>
        <p className="mt-1.5 text-[11px] text-muted-foreground">Attached images are saved to your library as inspiration. Enter to send · Shift+Enter for a new line.</p>
      </div>
    </aside>
  );
}
