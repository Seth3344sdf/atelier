/** Pure logic behind the board's ideas (lib/board/insight): no database, no network. */
import { describe, expect, it } from "vitest";
import {
  boardAxes, boardPalette, centroid, clusterImages, contrastPicks, cos, coverage, findDuplicates, hamming, localBrief, localDescription, localIdentity,
  opposition, parseQueryLocal, rankForBoard, scoreSearch, toneOf, type InsightImage,
} from "@/lib/board/insight";

const vec = (...v: number[]) => v;
const img = (id: string, over: Partial<InsightImage> = {}): InsightImage => ({ id, caption: null, tags: [], palette: null, analysis: null, embedding: null, phash: null, ...over });
const dark = [{ hex: "#101018", proportion: 0.8 }, { hex: "#20202a", proportion: 0.2 }];
const light = [{ hex: "#f4f1ea", proportion: 0.7 }, { hex: "#e6e0d4", proportion: 0.3 }];
const warm = [{ hex: "#d9822b", proportion: 0.6 }, { hex: "#c2512f", proportion: 0.4 }];
const cool = [{ hex: "#1b6ca8", proportion: 0.7 }, { hex: "#2a9d99", proportion: 0.3 }];

describe("vectors and hashes", () => {
  it("cosine, centroid and hamming distance", () => {
    expect(cos(vec(1, 0), vec(1, 0))).toBeCloseTo(1);
    expect(cos(vec(1, 0), vec(0, 1))).toBeCloseTo(0);
    expect(cos(null, vec(1))).toBe(0);
    expect(centroid([vec(1, 0), vec(0, 1)])).toEqual([0.5, 0.5]);
    expect(centroid([])).toBeNull();
    expect(hamming("ff00", "ff00")).toBe(0);
    expect(hamming("ff00", "fe00")).toBe(1);
    expect(hamming("ff00", null)).toBe(64);
  });
  it("reads tone from a palette", () => {
    expect(toneOf(dark)!.lightness).toBeLessThan(0.2);
    expect(toneOf(light)!.lightness).toBeGreaterThan(0.8);
    expect(toneOf(warm)!.warmth).toBeGreaterThan(0.5);
    expect(toneOf(cool)!.warmth).toBeLessThan(-0.5);
    expect(toneOf(null)).toBeNull();
  });
});

describe("organise (C13)", () => {
  const a = [0, 1, 2].map((i) => img(`a${i}`, { embedding: vec(1, 0.02 * i, 0), tags: ["portrait"], palette: dark }));
  const b = [0, 1, 2].map((i) => img(`b${i}`, { embedding: vec(0, 1, 0.02 * i), tags: ["flower"], palette: light }));
  it("groups by visual similarity, every image exactly once, with distinct names", () => {
    const groups = clusterImages([a[0]!, b[0]!, a[1]!, b[1]!, a[2]!, b[2]!]);
    expect(groups).toHaveLength(2);
    expect(groups.flatMap((g) => g.ids).sort()).toEqual(["a0", "a1", "a2", "b0", "b1", "b2"]);
    for (const g of groups) expect(new Set(g.ids.map((id) => id[0])).size).toBe(1);
    expect(new Set(groups.map((g) => g.name)).size).toBe(2);
    expect(groups.map((g) => g.name.toLowerCase()).join(" ")).toMatch(/portrait/);
  });
  it("is deterministic", () => {
    expect(clusterImages([...a, ...b])).toEqual(clusterImages([...a, ...b]));
  });
  it("falls back to tone when there are no embeddings, and keeps small boards as one group", () => {
    const noVec = [img("d1", { palette: dark }), img("d2", { palette: dark }), img("l1", { palette: light }), img("l2", { palette: light })];
    const groups = clusterImages(noVec);
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.ids.sort().join()).sort()).toEqual(["d1,d2", "l1,l2"]);
    expect(clusterImages([img("x"), img("y")])).toHaveLength(1);
    expect(clusterImages([])).toEqual([]);
  });
});

describe("duplicates (C17)", () => {
  it("finds exact repeats, near duplicates by hash and by embedding, and repetitive clusters", () => {
    const images = [
      img("a", { phash: "ffff0000ffff0000", embedding: vec(1, 0, 0) }),
      img("a-resized", { phash: "ffff0000ffff0001", embedding: vec(0.2, 0.9, 0) }),
      img("b", { phash: "0123456789abcdef", embedding: vec(0, 0, 1) }),
      img("b-like", { phash: "fedcba9876543210", embedding: vec(0, 0.05, 1) }),
      img("r1", { embedding: vec(0.6, 0.8, 0.05) }), img("r2", { embedding: vec(0.62, 0.78, 0.3) }), img("r3", { embedding: vec(0.6, 0.8, -0.3) }),
      img("alone", { embedding: vec(-1, 0, 0) }),
    ];
    const r = findDuplicates(images, ["a", "a", "a-resized", "b", "b-like", "r1", "r2", "r3", "alone"]);
    expect(r.exact).toEqual([{ asset_id: "a", count: 2 }]);
    expect(r.near).toContainEqual({ ids: ["a", "a-resized"], reason: "hash" });
    expect(r.near).toContainEqual({ ids: ["b", "b-like"], reason: "embedding" });
    expect(r.repetitive.some((g) => ["r1", "r2", "r3"].every((id) => g.ids.includes(id)))).toBe(true);
    expect(JSON.stringify(r)).not.toContain("alone");
  });
  it("reports nothing for a varied board", () => {
    const r = findDuplicates([img("x", { embedding: vec(1, 0) }), img("y", { embedding: vec(0, 1) })]);
    expect(r).toEqual({ exact: [], near: [], repetitive: [] });
  });
});

describe("what's missing (C18)", () => {
  const portrait = (id: string) => img(id, { caption: "close-up portrait of a woman", tags: ["portrait"], palette: dark, analysis: { lighting: "soft diffused window light", subjects: ["woman"], mood: ["calm"] } });
  it("says there is not enough data below four images", () => {
    const r = coverage([portrait("1"), portrait("2")]);
    expect(r.enough).toBe(false);
    expect(r.gaps).toEqual([]);
    expect(r.sample).toBe(2);
  });
  it("returns 3 to 5 specific gaps with a search for each, never a covered bucket", () => {
    const r = coverage([1, 2, 3, 4, 5].map((i) => portrait(String(i))));
    expect(r.enough).toBe(true);
    expect(r.gaps.length).toBeGreaterThanOrEqual(3);
    expect(r.gaps.length).toBeLessThanOrEqual(5);
    for (const g of r.gaps) {
      expect(g.search.length).toBeGreaterThan(3);
      expect(g.suggestion.length).toBeGreaterThan(10);
    }
    const missing = r.gaps.map((g) => g.missing);
    expect(missing).not.toContain("people");
    expect(missing).not.toContain("soft light");
    expect(missing).not.toContain("close-ups");
    // A dimension with nothing at all (type, texture) outranks one missing bucket of several.
    expect(r.gaps.slice(0, 2).map((g) => g.dimension).sort()).toEqual(["texture", "type"]);
    expect(r.covered.find((c) => c.dimension === "subjects")!.counts.people).toBe(5);
  });
});

describe("contrast (C16)", () => {
  const board = [img("1", { palette: dark }), img("2", { palette: dark }), img("3", { palette: [{ hex: "#181820", proportion: 1 }] })];
  it("names the board's strongest axis and picks only images that oppose it", () => {
    const axes = boardAxes(board);
    expect(axes[0]!.key).toBe("lightness");
    expect(axes[0]!.board_is).toBe("dark");
    expect(axes[0]!.opposite).toMatch(/light/);
    const cands = [img("bright", { palette: light }), img("also-dark", { palette: dark }), img("no-palette")];
    expect(opposition(cands[0]!, axes[0]!)).toBeGreaterThan(0.5);
    expect(opposition(cands[1]!, axes[0]!)).toBe(0);
    const picks = contrastPicks(cands, axes);
    expect(picks[0]!.ids).toEqual(["bright"]);
  });
  it("has no axis for a board without measured colours", () => {
    expect(boardAxes([img("x"), img("y")])).toEqual([]);
  });
});

describe("for this board (C9)", () => {
  const cands = [img("near", { embedding: vec(1, 0.1, 0) }), img("far", { embedding: vec(0, 0, 1) }), img("taste", { embedding: vec(0.8, 0.6, 0) }), img("no-vec")];
  it("ranks by fit to the board, nudged by taste; images without an embedding are left out", () => {
    const r = rankForBoard(cands, { board: vec(1, 0, 0), taste: vec(0, 1, 0), dismissed: [] });
    expect(r.map((x) => x.id)).toEqual(["taste", "near", "far"]);
    expect(rankForBoard(cands, { board: vec(1, 0, 0), taste: null, dismissed: [] })[0]!.id).toBe("near");
    expect(rankForBoard(cands, { board: null, taste: null, dismissed: [] })).toEqual([]);
  });
  it("dismissing teaches it: images very like a dismissed one drop down", () => {
    const before = rankForBoard(cands, { board: vec(1, 0, 0), taste: null, dismissed: [] }).map((x) => x.id);
    const after = rankForBoard(cands, { board: vec(1, 0, 0), taste: null, dismissed: [vec(1, 0.1, 0)] }).map((x) => x.id);
    expect(before[0]).toBe("near");
    expect(after[0]).toBe("taste");
  });
});

describe("search by description (C7)", () => {
  it("reads tone, attributes and subject words from a description", () => {
    const q = parseQueryLocal("warm portraits with hard light");
    expect(q.tone.warmth).toBe("warm");
    expect(q.tone.lightness).toBeUndefined();
    expect(q.attributes).toContain("hard light");
    expect(q.terms).toContain("portrait");
    expect(parseQueryLocal("dark moody interiors").tone.lightness).toBe("dark");
    expect(parseQueryLocal("muted cool landscape").tone).toEqual({ warmth: "cool", saturation: "muted" });
  });
  it("scores a match and says why; says nothing for a non-match", () => {
    const q = parseQueryLocal("warm portraits with hard light");
    const hit = scoreSearch(img("p", { tags: ["portrait"], caption: "a man in a doorway", palette: warm, analysis: { lighting: "hard light from the left" } }), q, null)!;
    expect(hit.why.join(" | ")).toMatch(/tagged portrait/);
    expect(hit.why.join(" | ")).toMatch(/hard light/);
    expect(hit.why.join(" | ")).toMatch(/warm palette/);
    expect(scoreSearch(img("n", { tags: ["car"], caption: "a blue car", palette: cool }), q, null)).toBeNull();
    const weak = scoreSearch(img("c", { caption: "portrait of a girl" }), q, null)!;
    expect(weak.score).toBeLessThan(hit.score);
    expect(weak.why[0]).toMatch(/caption mentions portrait/);
    // Visual-meaning similarity only counts when the embedding model can compare text with images.
    expect(scoreSearch(img("v"), q, 0.4)!.why).toEqual(["looks like what you described"]);
    expect(scoreSearch(img("v"), q, 0.05)).toBeNull();
  });
});

describe("local text (C14, C19, C20): facts only", () => {
  const images = [1, 2, 3].map((i) => img(String(i), { palette: dark, tags: ["botanical"], analysis: { subjects: ["flower"], mood: ["quiet"], style_keywords: ["engraving"], lighting: "flat even light" } }));
  it("describes a board from its subjects, palette and mood", () => {
    const d = localDescription("Plates", images);
    expect(d).toMatch(/3 references around flower/);
    expect(d).toMatch(/dark/);
    expect(d).toMatch(/quiet/);
    expect(localDescription("Empty", [])).toBe("Empty has no images yet.");
  });
  it("drafts a brief that does not invent an objective or audience", () => {
    const b = localBrief("Plates", images);
    expect(b.objective).toMatch(/^Not stated on the board/);
    expect(b.audience).toMatch(/^Not stated on the board/);
    expect(b.idea).toMatch(/flower/);
    expect(b.do.length).toBeGreaterThan(0);
    expect(b.deliverables.length).toBeGreaterThanOrEqual(3);
    expect(localBrief("Plates", images, ["Launch the autumn tea range"]).objective).toMatch(/autumn tea range/);
  });
  it("drafts an identity sheet with a palette from measured colours and three applications", () => {
    const idn = localIdentity("Plates", [...images, img("w", { palette: warm })]);
    expect(idn.palette.length).toBeGreaterThanOrEqual(2);
    for (const p of idn.palette) expect(p.hex).toMatch(/^#[0-9a-f]{6}$/);
    expect(idn.palette.some((p) => p.role === "neutral")).toBe(true);
    expect(idn.palette.some((p) => p.role === "primary")).toBe(true);
    expect(idn.applications).toHaveLength(3);
    expect(idn.logo_direction).toMatch(/Plates/);
    expect(boardPalette([])).toEqual([]);
  });
});
