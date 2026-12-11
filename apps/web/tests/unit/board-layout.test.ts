import { describe, expect, it } from "vitest";
import { colourKey, findFreeSpot, fitBox, gridLayout, isFree, masonryLayout, noteSize } from "@/lib/board-layout";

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

describe("findFreeSpot", () => {
  it("uses the requested spot when it is empty", () => {
    expect(findFreeSpot([], 200, 100, { x: 0, y: 0 })).toEqual({ x: -100, y: -50 });
  });
  it("never lands on top of an existing image, and stays close", () => {
    const occupied = [{ x: -150, y: -100, w: 300, h: 200 }];
    const p = findFreeSpot(occupied, 200, 100, { x: 0, y: 0 });
    const hit = p.x < 150 + 24 && p.x + 200 + 24 > -150 && p.y < 100 + 24 && p.y + 100 + 24 > -100;
    expect(hit).toBe(false);
    expect(Math.hypot(p.x + 100, p.y + 50)).toBeLessThan(400);
  });
  it("falls back to the right of everything when the area is full", () => {
    const wall = Array.from({ length: 30 }, (_, i) => Array.from({ length: 30 }, (_, j) => ({ x: -3000 + i * 200, y: -3000 + j * 200, w: 200, h: 200 }))).flat();
    expect(findFreeSpot(wall, 200, 200, { x: 0, y: 0 }).x).toBeGreaterThan(3000);
  });
});

describe("noteSize", () => {
  it("keeps short notes at the default size", () => {
    expect(noteSize("")).toEqual({ w: 220, h: 170 });
    expect(noteSize("Gold is the ground.")).toEqual({ w: 220, h: 170 });
  });
  it("widens and grows for long text so nothing is clipped, up to a cap", () => {
    const long = noteSize("Palette: burnished gold leaf and ochre, moving into warm sienna and umber, with deep lapis blue as the one cool accent. ".repeat(3));
    expect(long.w).toBe(280);
    expect(long.h).toBeGreaterThan(170);
    expect(noteSize("x".repeat(5000)).h).toBe(640);
    expect(noteSize("a\nb\nc\nd\ne\nf\ng\nh").h).toBeGreaterThan(170);
  });
});

describe("colourKey", () => {
  const p = (hex: string) => [{ hex, proportion: 1 }];
  it("orders colours around the wheel, neutrals after colours, empty last", () => {
    const keys = ["#d23c2c", "#d8b23a", "#3c9a4a", "#2c4fd2", "#f0f0f0", "#202020"].map((h) => colourKey(p(h)));
    expect([...keys].sort((a, b) => a - b)).toEqual(keys);
    expect(colourKey([])).toBe(999);
    expect(colourKey(null)).toBe(999);
  });
  it("judges an image by its most saturated significant colour, not its background", () => {
    const blackWithGold = [{ hex: "#0a0a0a", proportion: 0.7 }, { hex: "#c6a757", proportion: 0.3 }];
    expect(colourKey(blackWithGold)).toBeLessThan(90);
  });
});

describe("isFree", () => {
  const taken = [{ x: 0, y: 0, w: 100, h: 100 }];
  it("needs the gap as well as no overlap", () => {
    expect(isFree(taken, { x: 110, y: 0, w: 50, h: 50 }, 24)).toBe(false);
    expect(isFree(taken, { x: 130, y: 0, w: 50, h: 50 }, 24)).toBe(true);
    expect(isFree([], { x: 0, y: 0, w: 50, h: 50 })).toBe(true);
  });
});
