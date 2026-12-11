"use client";
import { createShapeId, EASINGS, type Editor, type TLShapeId, type TLShapePartial } from "tldraw";
import { findFreeSpot, fitBox, gridLayout } from "@/lib/board-layout";
import type { ImageCardShape } from "./shapes";

const SETTLE = { duration: 320, easing: EASINGS.easeOutCubic };

/** Page-space boxes of everything at the top level of the page, optionally leaving some out. */
export function occupied(editor: Editor, except?: Set<TLShapeId>) {
  return editor.getCurrentPageShapes().flatMap((s) => {
    if (s.parentId !== editor.getCurrentPageId() || except?.has(s.id)) return [];
    const b = editor.getShapePageBounds(s.id);
    return b ? [{ x: b.minX, y: b.minY, w: b.width, h: b.height }] : [];
  });
}

/**
 * Put library images on the board: a neat grid, in the free space nearest `at` (default: the middle
 * of the view), settling in with a short fade and lift. One undo step removes them all.
 */
export function placeImages(
  editor: Editor,
  items: { assetId: string; width: number | null; height: number | null }[],
  opts: { at?: { x: number; y: number }; exact?: boolean; select?: boolean; mark?: boolean } = {},
): TLShapeId[] {
  if (!items.length) return [];
  const boxes = items.map((it, i) => ({ id: String(i), ...fitBox(it.width, it.height, items.length > 1 ? 240 : 280) }));
  const laid = items.length > 1 ? gridLayout(boxes, { originX: 0, originY: 0, cell: 240, gap: 20 }) : [{ x: 0, y: 0, ...boxes[0]! }];
  const blockW = Math.max(...laid.map((p) => p.x + p.w));
  const blockH = Math.max(...laid.map((p) => p.y + p.h));
  const center = opts.at ?? editor.getViewportPageBounds().center;
  const origin = opts.exact ? { x: center.x - blockW / 2, y: center.y - blockH / 2 } : findFreeSpot(occupied(editor), blockW, blockH, center);
  const ids = laid.map(() => createShapeId());
  if (opts.mark !== false) editor.markHistoryStoppingPoint("place images");
  editor.createShapes<ImageCardShape>(laid.map((p, i) => ({
    id: ids[i]!, type: "atelier-image", x: origin.x + p.x, y: origin.y + p.y + 14, opacity: 0,
    props: { assetId: items[Number(p.id)]!.assetId, w: p.w, h: p.h },
  })));
  editor.animateShapes(laid.map((p, i) => ({ id: ids[i]!, type: "atelier-image", x: origin.x + p.x, y: origin.y + p.y, opacity: 1 })), { animation: SETTLE });
  if (opts.select) editor.select(...ids);
  return ids;
}

/** Move shapes to new positions (and sizes) with an easing, as one undo step; or at once when animate is false. */
export function settleShapes(editor: Editor, partials: TLShapePartial[], opts: { animate?: boolean; mark?: boolean } = {}) {
  if (!partials.length) return;
  if (opts.mark !== false) editor.markHistoryStoppingPoint("arrange");
  if (opts.animate === false) editor.updateShapes(partials);
  else editor.animateShapes(partials, { animation: { duration: 380, easing: EASINGS.easeInOutCubic } });
}

/** Free space near a page point, for a block of w×h. */
export function spotNear(editor: Editor, w: number, h: number, at?: { x: number; y: number }) {
  return findFreeSpot(occupied(editor), w, h, at ?? editor.getViewportPageBounds().center);
}
