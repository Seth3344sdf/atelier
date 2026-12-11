/** Pure layout helpers for the board's auto-arrange (unit-tested). */
import { hexToRgb } from "@atelier/shared";
export interface LayoutItem {
  id: string;
  w: number;
  h: number;
}
export interface Placed {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Uniform grid: every item scaled to `cell` width, rows aligned to the tallest item in the row. */
export function gridLayout(items: LayoutItem[], opts: { originX: number; originY: number; columns?: number; cell?: number; gap?: number }): Placed[] {
  const cell = opts.cell ?? 240;
  const gap = opts.gap ?? 24;
  const columns = opts.columns ?? Math.max(1, Math.ceil(Math.sqrt(items.length)));
  const out: Placed[] = [];
  let y = opts.originY;
  for (let r = 0; r * columns < items.length; r++) {
    const row = items.slice(r * columns, r * columns + columns).map((it) => ({ ...it, h: (it.h / Math.max(1, it.w)) * cell, w: cell }));
    const rowH = Math.max(...row.map((i) => i.h));
    row.forEach((it, c) => out.push({ id: it.id, x: opts.originX + c * (cell + gap), y: y + (rowH - it.h) / 2, w: it.w, h: it.h }));
    y += rowH + gap;
  }
  return out;
}

/** Masonry: fixed column width, each item goes into the currently shortest column. */
export function masonryLayout(items: LayoutItem[], opts: { originX: number; originY: number; columns?: number; colWidth?: number; gap?: number }): Placed[] {
  const colWidth = opts.colWidth ?? 240;
  const gap = opts.gap ?? 16;
  const columns = opts.columns ?? Math.max(1, Math.min(6, Math.ceil(Math.sqrt(items.length * 1.5))));
  const heights = new Array<number>(columns).fill(0);
  return items.map((it) => {
    const h = (it.h / Math.max(1, it.w)) * colWidth;
    const col = heights.indexOf(Math.min(...heights));
    const placed = { id: it.id, x: opts.originX + col * (colWidth + gap), y: opts.originY + heights[col]!, w: colWidth, h };
    heights[col]! += h + gap;
    return placed;
  });
}

/** Fit an image's natural size into a max box, preserving aspect ratio. */
export function fitBox(w: number | null, h: number | null, max = 280): { w: number; h: number } {
  const ww = w && w > 0 ? w : 4;
  const hh = h && h > 0 ? h : 5;
  const s = max / Math.max(ww, hh);
  return { w: Math.round(ww * s), h: Math.round(hh * s) };
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Is a w×h block at (x, y) clear of every box, keeping `gap` between them? */
export function isFree(occupied: Box[], block: Box, gap = 24): boolean {
  return !occupied.some((o) => overlaps(block, o, gap));
}

const overlaps = (a: Box, b: Box, pad: number) =>
  a.x < b.x + b.w + pad && a.x + a.w + pad > b.x && a.y < b.y + b.h + pad && a.y + a.h + pad > b.y;

/**
 * The free spot nearest `center` for a w×h block, so new images never land on top of others.
 * Searches outward in rings of candidate positions; falls back to the right of everything.
 */
export function findFreeSpot(occupied: Box[], w: number, h: number, center: { x: number; y: number }, gap = 24): { x: number; y: number } {
  const start = { x: center.x - w / 2, y: center.y - h / 2 };
  const free = (p: { x: number; y: number }) => !occupied.some((o) => overlaps({ x: p.x, y: p.y, w, h }, o, gap));
  if (free(start)) return start;
  const stepX = w / 2 + gap, stepY = h / 2 + gap;
  for (let ring = 1; ring <= 12; ring++) {
    const candidates: { x: number; y: number; d: number }[] = [];
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const p = { x: start.x + i * stepX, y: start.y + j * stepY };
        candidates.push({ ...p, d: Math.hypot(i * stepX, j * stepY) });
      }
    }
    const best = candidates.sort((a, b) => a.d - b.d).find(free);
    if (best) return { x: best.x, y: best.y };
  }
  const right = occupied.length ? Math.max(...occupied.map((o) => o.x + o.w)) : start.x;
  return { x: right + gap * 2, y: start.y };
}

/** A note big enough to show its text (15px/1.4 type, 12px padding), so nothing is clipped. */
export function noteSize(text: string): { w: number; h: number } {
  const w = text.length > 160 ? 280 : 220;
  const perLine = Math.floor((w - 24) / 7.6);
  const lines = text.split("\n").reduce((n, para) => n + Math.max(1, Math.ceil(para.length / perLine)), 0);
  return { w, h: Math.min(640, Math.max(170, Math.ceil(24 + lines * 21 + 10))) };
}

/** Hue of an image's strongest colour; greys sort after colours, by lightness. */
export function colourKey(palette: { hex: string; proportion: number }[] | null | undefined): number {
  const pal = palette ?? [];
  const pick = [...pal].sort((a, b) => sat(b.hex) * b.proportion - sat(a.hex) * a.proportion)[0];
  if (!pick) return 999;
  const [r, g, b] = hexToRgb(pick.hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max - min < 0.08) return 400 + (1 - (max + min) / 2) * 100; // neutrals after colours, light to dark
  const d = max - min;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return ((h * 60) + 360) % 360;
}
function sat(hex: string) {
  const [r, g, b] = hexToRgb(hex);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}
