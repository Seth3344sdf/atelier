/** Pure layout helpers for the board's auto-arrange (unit-tested). */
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
