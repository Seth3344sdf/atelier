"use client";
/**
 * Board actions shared by the toolbar, the assistant's quick buttons and the edits Claude makes.
 * Each works on the tldraw editor directly and records one undo step unless told not to.
 */
import { createShapeId, type Editor, type TLShape, type TLShapeId, type TLShapePartial } from "tldraw";
import { Box as TLBox } from "tldraw";
import { colourKey, findFreeSpot, gridLayout, isFree, masonryLayout, noteSize, type Box, type Placed } from "@/lib/board-layout";

export { colourKey, noteSize };
import { useBoardAssets } from "./asset-store";
import { occupied, placeImages, settleShapes, spotNear } from "./placement";
import { NOTE_COLORS, type ImageCardShape, type NoteShape, type SwatchShape } from "./shapes";

export type Layout = "grid" | "masonry" | "row" | "column";

/** Page-space bounds around several shapes. */
function boundsOf(editor: Editor, ids: TLShapeId[]) {
  const boxes = ids.map((id) => editor.getShapePageBounds(id)).filter((b): b is TLBox => Boolean(b));
  return boxes.length ? TLBox.Common(boxes) : null;
}

export function imageShapes(editor: Editor, ids?: TLShapeId[]): ImageCardShape[] {
  const list = ids ? ids.map((id) => editor.getShape(id)).filter((s): s is TLShape => Boolean(s)) : editor.getSelectedShapes();
  return list.filter((s): s is ImageCardShape => s.type === "atelier-image");
}

function lineLayout(items: { id: string; w: number; h: number }[], origin: { x: number; y: number }, dir: "row" | "column", size = 240, gap = 24): Placed[] {
  let cursor = dir === "row" ? origin.x : origin.y;
  return items.map((it) => {
    const scale = dir === "row" ? size / Math.max(1, it.h) : size / Math.max(1, it.w);
    const w = it.w * scale, h = it.h * scale;
    const p = dir === "row" ? { id: it.id, x: cursor, y: origin.y, w, h } : { id: it.id, x: origin.x, y: cursor, w, h };
    cursor += (dir === "row" ? w : h) + gap;
    return p;
  });
}

/**
 * Arrange shapes. Targets: the given ids (in that order), else the selection, else a selected frame's
 * contents, else everything at the top level of the page.
 */
export function arrangeShapes(editor: Editor, layout: Layout, opts: { ids?: TLShapeId[]; animate?: boolean; mark?: boolean; origin?: { x: number; y: number } } = {}): number {
  const sel = editor.getSelectedShapes();
  const frameSel = !opts.ids && sel.length === 1 && sel[0]!.type === "frame" ? sel[0]! : null;
  const targets = opts.ids
    ? opts.ids.map((id) => editor.getShape(id)).filter((s): s is TLShape => Boolean(s) && s!.type !== "frame")
    : frameSel
      ? editor.getSortedChildIdsForParent(frameSel.id).map((id) => editor.getShape(id)!).filter((s) => s.type !== "frame")
      : sel.length > 1
        ? sel
        : editor.getCurrentPageShapesSorted().filter((s) => s.parentId === editor.getCurrentPageId() && s.type !== "frame");
  if (targets.length < 2) return 0;
  const local = frameSel !== null;
  const pageBounds = boundsOf(editor, targets.map((t) => t.id));
  const origin = local ? { x: 32, y: 40 } : opts.origin ?? { x: pageBounds?.minX ?? 0, y: pageBounds?.minY ?? 0 };
  const items = targets.map((s) => ({ id: s.id, w: (s.props as { w: number }).w, h: (s.props as { h: number }).h }));
  const placed =
    layout === "grid" ? gridLayout(items, { originX: origin.x, originY: origin.y })
      : layout === "masonry" ? masonryLayout(items, { originX: origin.x, originY: origin.y })
        : lineLayout(items, origin, layout);
  const partials: TLShapePartial[] = placed.map((p) => {
    const s = editor.getShape(p.id as TLShapeId)!;
    const resizable = s.type === "atelier-image" || s.type === "atelier-slot";
    const at = local ? { x: p.x, y: p.y } : editor.getPointInParentSpace(s.id, { x: p.x, y: p.y });
    return { id: s.id, type: s.type, x: at.x, y: at.y, rotation: 0, ...(resizable ? { props: { w: p.w, h: p.h } } : {}) };
  });
  if (frameSel) {
    partials.push({ id: frameSel.id, type: "frame", props: { w: Math.max(...placed.map((p) => p.x + p.w)) + 32, h: Math.max(...placed.map((p) => p.y + p.h)) + 32 } });
  }
  settleShapes(editor, partials, { animate: opts.animate, mark: opts.mark });
  return targets.length;
}

/**
 * Lay several groups out side by side (wrapping into rows), each clear of everything else on the
 * board, so groups that are then framed never overlap. Shapes leave any frame they were in; frames
 * left empty are removed. Used when the assistant regroups a board in one go.
 */
export function groupPlacer(editor: Editor, moving: TLShapeId[], gap = 120) {
  const pageId = editor.getCurrentPageId();
  const movingSet = new Set(moving.filter((id) => editor.getShape(id)));
  const oldFrames = new Set([...movingSet].map((id) => editor.getShape(id)!.parentId).filter((p): p is TLShapeId => p.startsWith("shape:")));
  const nested = [...movingSet].filter((id) => editor.getShape(id)!.parentId !== pageId);
  if (nested.length) editor.reparentShapes(nested, pageId);
  const empty = [...oldFrames].filter((f) => editor.getShape(f) && editor.getSortedChildIdsForParent(f).length === 0);
  if (empty.length) editor.deleteShapes(empty);
  const start = boundsOf(editor, [...movingSet]);
  const fixed = occupied(editor, movingSet);
  const placed: Box[] = [];
  let cursor = { x: start?.minX ?? 0, y: start?.minY ?? 0 };
  let rowBottom = cursor.y;
  const rowLimit = cursor.x + 2600;
  return {
    place(ids: TLShapeId[], layout: Layout): number {
      if (ids.length === 1) {
        const s = editor.getShape(ids[0]!)!;
        editor.updateShape({ id: s.id, type: s.type, x: cursor.x, y: cursor.y });
      }
      const n = ids.length > 1 ? arrangeShapes(editor, layout, { ids, animate: false, mark: false, origin: cursor }) : ids.length;
      const b = n ? boundsOf(editor, ids) : null;
      if (!b) return 0;
      // Keep the row: slide right past obstacles first, and only then search nearby.
      const avoid = [...fixed, ...placed];
      let spot: { x: number; y: number } | null = null;
      for (let k = 0; k < 24 && !spot; k++) {
        const p = { x: b.minX + k * 160, y: b.minY };
        if (isFree(avoid, { ...p, w: b.width, h: b.height }, gap)) spot = p;
      }
      spot ??= findFreeSpot(avoid, b.width, b.height, { x: b.center.x, y: b.center.y }, gap);
      const dx = spot.x - b.minX, dy = spot.y - b.minY;
      if (dx || dy) editor.updateShapes(ids.map((id) => { const s = editor.getShape(id)!; return { id, type: s.type, x: s.x + dx, y: s.y + dy }; }));
      placed.push({ x: spot.x, y: spot.y, w: b.width, h: b.height });
      rowBottom = Math.max(rowBottom, spot.y + b.height);
      cursor = spot.x + b.width + gap > rowLimit ? { x: start?.minX ?? 0, y: rowBottom + gap } : { x: spot.x + b.width + gap, y: spot.y };
      return n;
    },
  };
}

/** Would a frame around these shapes also cover shapes that are not in it? */
export function coversOthers(editor: Editor, ids: TLShapeId[], pad = 32): boolean {
  const b = boundsOf(editor, ids);
  if (!b) return false;
  const members = new Set<string>(ids);
  const parents = new Set<string>(ids.map((id) => editor.getShape(id)?.parentId ?? ""));
  const area = { x: b.minX - pad, y: b.minY - pad, w: b.width + pad * 2, h: b.height + pad * 2 };
  return editor.getCurrentPageShapes().some((s) => {
    if (members.has(s.id) || parents.has(s.id) || s.type === "frame") return false;
    const o = editor.getShapePageBounds(s.id);
    return Boolean(o) && o!.minX < area.x + area.w && o!.maxX > area.x && o!.minY < area.y + area.h && o!.maxY > area.y;
  });
}

/** Wrap shapes in a named frame sized to fit them. */
export function frameShapes(editor: Editor, ids: TLShapeId[], name?: string, opts: { mark?: boolean } = {}): TLShapeId | null {
  const shapeIds = ids.filter((id) => editor.getShape(id) && editor.getShape(id)!.type !== "frame");
  if (!shapeIds.length) return null;
  const b = boundsOf(editor, shapeIds)!;
  const id = createShapeId();
  const pad = 32;
  const count = editor.getCurrentPageShapes().filter((s) => s.type === "frame").length;
  if (opts.mark !== false) editor.markHistoryStoppingPoint("frame");
  // Explicit page parent: otherwise tldraw nests the new frame inside any frame that contains its origin.
  editor.createShape({ id, type: "frame", parentId: editor.getCurrentPageId(), x: b.minX - pad, y: b.minY - pad - 8, props: { w: b.width + pad * 2, h: b.height + pad * 2 + 8, name: name || `Group ${count + 1}` } });
  editor.sendToBack([id]);
  editor.reparentShapes(shapeIds, id);
  return id;
}

/** Point just right of a shape, or free space in view. */
/** Bounds of a shape's outermost frame (or the shape itself), so notes and chips land outside frames. */
function anchorBounds(editor: Editor, id: TLShapeId | null | undefined) {
  let shape = id ? editor.getShape(id) : undefined;
  while (shape && shape.parentId.startsWith("shape:")) shape = editor.getShape(shape.parentId as TLShapeId);
  return shape ? editor.getShapePageBounds(shape.id) ?? null : null;
}

function beside(editor: Editor, nearId: TLShapeId | null, w: number, h: number) {
  const b = anchorBounds(editor, nearId);
  return spotNear(editor, w, h, b ? { x: b.maxX + 40 + w / 2, y: b.minY + h / 2 } : undefined);
}

export function addNote(editor: Editor, text = "", opts: { near?: TLShapeId | null; edit?: boolean; mark?: boolean } = {}): TLShapeId {
  const id = createShapeId();
  const { w, h } = noteSize(text);
  const at = beside(editor, opts.near ?? null, w, h);
  if (opts.mark !== false) editor.markHistoryStoppingPoint("note");
  editor.createShape<NoteShape>({ id, type: "atelier-note", x: at.x, y: at.y, props: { w, h, text, color: NOTE_COLORS[Math.floor(Math.random() * NOTE_COLORS.length)]! } });
  if (opts.edit) {
    editor.select(id);
    editor.setEditingShape(id);
  }
  return id;
}

export function addSwatches(editor: Editor, hexes: string[], opts: { near?: TLShapeId | null; labels?: string[]; mark?: boolean } = {}): number {
  if (!hexes.length) return 0;
  const w = hexes.length * 72 - 8;
  const nearB = anchorBounds(editor, opts.near);
  // Just under the image when there is room; otherwise the nearest free space, never on top of cards.
  const at = spotNear(editor, w, 84, nearB ? { x: nearB.minX + w / 2, y: nearB.maxY + 24 + 42 } : undefined);
  if (opts.mark !== false) editor.markHistoryStoppingPoint("swatches");
  editor.createShapes<SwatchShape>(hexes.map((hex, i) => ({ id: createShapeId(), type: "atelier-swatch", x: at.x + i * 72, y: at.y, props: { w: 64, h: 84, hex, label: opts.labels?.[i] ?? "" } })));
  return hexes.length;
}

/** Colour chips under each selected image, from its measured palette. */
export function pullSwatches(editor: Editor): number {
  const imgs = imageShapes(editor);
  if (!imgs.length) return 0;
  const assets = useBoardAssets.getState().assets;
  editor.markHistoryStoppingPoint("swatches");
  let n = 0;
  for (const img of imgs) {
    const pal = (assets[img.props.assetId]?.palette ?? []).slice(0, 5);
    n += addSwatches(editor, pal.map((p) => p.hex), { near: img.id, labels: pal.map((p) => `${Math.round(p.proportion * 100)}%`), mark: false });
  }
  return n;
}

/** Sort images (the selection, or every image on the page) into a colour-wheel grid. */
export function sortByColour(editor: Editor): number {
  const assets = useBoardAssets.getState().assets;
  const sel = imageShapes(editor);
  const imgs = sel.length > 1 ? sel : editor.getCurrentPageShapes().filter((s): s is ImageCardShape => s.type === "atelier-image" && s.parentId === editor.getCurrentPageId());
  const ordered = [...imgs].sort((a, b) => colourKey(assets[a.props.assetId]?.palette) - colourKey(assets[b.props.assetId]?.palette));
  return arrangeShapes(editor, "grid", { ids: ordered.map((s) => s.id) });
}

/** Place a generation's slots beside a shape or in free space. */
export function placeGenerationSlots(editor: Editor, g: { id: string; width: number; height: number; count: number; prompt: string }, near?: TLShapeId | null, opts: { mark?: boolean } = {}) {
  const box = { w: 260, h: Math.round((260 * g.height) / Math.max(1, g.width)) };
  const total = { w: g.count * (box.w + 24) - 24, h: box.h };
  const at = beside(editor, near ?? null, total.w, total.h);
  if (opts.mark !== false) editor.markHistoryStoppingPoint("generate");
  editor.createShapes(Array.from({ length: g.count }, (_, i) => ({
    id: createShapeId(), type: "atelier-slot", x: at.x + i * (box.w + 24), y: at.y,
    props: { ...box, generationId: g.id, status: "queued", prompt: g.prompt, assetId: "", index: i },
  })));
}

/** Image shapes on the page (inside frames too) by the asset they show. */
export function shapesByAsset(editor: Editor): Map<string, TLShapeId[]> {
  const out = new Map<string, TLShapeId[]>();
  for (const s of editor.getCurrentPageShapesSorted()) {
    if (s.type !== "atelier-image") continue;
    const id = (s as ImageCardShape).props.assetId;
    out.set(id, [...(out.get(id) ?? []), s.id]);
  }
  return out;
}

/**
 * One-click organise: put each group of images in its own named frame, side by side, with the
 * same rules the assistant uses when it regroups a board. One undo step. Returns frames made.
 */
export function organiseInto(editor: Editor, groups: { name: string; ids: string[] }[]): number {
  const byAsset = shapesByAsset(editor);
  const sets = groups.map((g) => ({ name: g.name, shapes: g.ids.flatMap((id) => byAsset.get(id) ?? []) })).filter((g) => g.shapes.length);
  if (!sets.length) return 0;
  editor.markHistoryStoppingPoint("organise");
  const placer = groupPlacer(editor, sets.flatMap((g) => g.shapes));
  let made = 0;
  for (const g of sets) {
    placer.place(g.shapes, "grid");
    if (frameShapes(editor, g.shapes, g.name, { mark: false })) made++;
  }
  const b = boundsOf(editor, sets.flatMap((g) => g.shapes));
  if (b) editor.zoomToBounds(b, { inset: 80, animation: { duration: 420 } });
  return made;
}

/** Keep the first placement of each asset and delete the others. Returns how many were removed. */
export function removeExtraPlacements(editor: Editor, assetIds: string[]): number {
  const byAsset = shapesByAsset(editor);
  const extra = assetIds.flatMap((id) => (byAsset.get(id) ?? []).slice(1));
  if (!extra.length) return 0;
  editor.markHistoryStoppingPoint("remove duplicates");
  editor.deleteShapes(extra);
  return extra.length;
}

/** Remove every placement of these assets except the first asset's (near duplicates: keep one picture). */
export function keepOnlyFirst(editor: Editor, assetIds: string[]): number {
  const byAsset = shapesByAsset(editor);
  const gone = assetIds.slice(1).flatMap((id) => byAsset.get(id) ?? []);
  if (!gone.length) return 0;
  editor.markHistoryStoppingPoint("remove duplicates");
  editor.deleteShapes(gone);
  return gone.length;
}

/** Pile the placements of these assets on the first one, fanned by a few pixels, so the board reads as one idea. */
export function stackAssets(editor: Editor, assetIds: string[]): number {
  const byAsset = shapesByAsset(editor);
  const shapes = assetIds.flatMap((id) => byAsset.get(id) ?? []);
  if (shapes.length < 2) return 0;
  const first = editor.getShapePageBounds(shapes[0]!);
  if (!first) return 0;
  const partials: TLShapePartial[] = shapes.slice(1).map((id, i) => {
    const s = editor.getShape(id)!;
    const at = editor.getPointInParentSpace(id, { x: first.minX + (i + 1) * 14, y: first.minY + (i + 1) * 14 });
    return { id, type: s.type, x: at.x, y: at.y, rotation: 0 };
  });
  settleShapes(editor, partials, { mark: true });
  editor.bringToFront([...shapes].reverse().slice(0, 1));
  editor.select(...shapes);
  return shapes.length;
}

/** Centre one asset's first placement in the view and select it. */
export function focusAsset(editor: Editor, assetId: string): boolean {
  const id = shapesByAsset(editor).get(assetId)?.[0];
  const b = id ? editor.getShapePageBounds(id) : null;
  if (!id || !b) return false;
  editor.select(id);
  editor.zoomToBounds(b, { inset: 160, animation: { duration: 380 } });
  return true;
}

export { placeImages };
