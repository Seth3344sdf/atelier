import { describe, expect, it } from "vitest";
import { fitBox, gridLayout, masonryLayout } from "@/lib/board-layout";

const items = Array.from({ length: 7 }, (_, i) => ({ id: String(i), w: 100, h: i % 2 ? 150 : 100 }));

describe("board auto-arrange", () => {
  it("grid places items in rows without overlap", () => {
    const p = gridLayout(items, { originX: 0, originY: 0, columns: 3, cell: 100, gap: 10 });
    expect(p).toHaveLength(7);
    expect(p.map((x) => x.x).slice(0, 3)).toEqual([0, 110, 220]);
    for (const a of p) for (const b of p) if (a.id !== b.id) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
  });
  it("masonry keeps width fixed and fills the shortest column", () => {
    const p = masonryLayout(items, { originX: 0, originY: 0, columns: 2, colWidth: 100, gap: 0 });
    expect(new Set(p.map((x) => x.w))).toEqual(new Set([100]));
    expect(p[2]!.x).toBe(0); // col0 height 100 < col1 height 150
  });
  it("fitBox preserves aspect", () => {
    expect(fitBox(1080, 1350, 270)).toEqual({ w: 216, h: 270 });
    expect(fitBox(null, null, 100)).toEqual({ w: 80, h: 100 });
  });
});
