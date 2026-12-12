import { describe, expect, it } from "vitest";
import { rgbToLab } from "@atelier/shared";
import { gradeColor, gradePixels, gradeTargets, MAX_PULL, meanColourDistance, tintAt } from "@/lib/editor/grade";

const palette = [{ hex: "#1b2a4a", weight: 0.3 }, { hex: "#c9a15d", weight: 0.4 }, { hex: "#f1e8d5", weight: 0.3 }];
/** A small test picture: a ramp of greys, some saturated colours, some pastels. */
const picture = Uint8Array.from([
  0, 0, 0, 255, 60, 60, 60, 255, 128, 128, 128, 255, 200, 200, 200, 255, 255, 255, 255, 255,
  220, 30, 30, 255, 30, 200, 60, 255, 40, 60, 220, 255, 240, 220, 30, 255,
  210, 180, 190, 128, 170, 200, 215, 0,
]);

describe("grade targets", () => {
  it("takes shadows from the dark colours and highlights from the light ones", () => {
    const t = gradeTargets(palette)!;
    const navy = rgbToLab([0x1b, 0x2a, 0x4a]), cream = rgbToLab([0xf1, 0xe8, 0xd5]);
    expect(t.shadow[0]).toBeCloseTo(navy[1], 5);
    expect(t.shadow[1]).toBeCloseTo(navy[2], 5);
    expect(t.highlight[1]).toBeCloseTo(cream[2], 5);
    expect(tintAt(0, t)).toEqual(t.shadow);
    expect(tintAt(100, t)).toEqual(t.highlight);
    expect(tintAt(50, t)).toEqual(t.mid);
  });
  it("is null without a usable colour", () => {
    expect(gradeTargets([])).toBeNull();
    expect(gradeTargets([{ hex: "not a colour" }])).toBeNull();
  });
});

describe("gradePixels", () => {
  it("returns the input unchanged at strength 0 and without a palette", () => {
    expect([...gradePixels(picture, 4, palette, 0)]).toEqual([...picture]);
    expect([...gradePixels(picture, 4, [], 0.8)]).toEqual([...picture]);
  });
  it("is deterministic and never touches alpha", () => {
    const a = gradePixels(picture, 4, palette, 0.7), b = gradePixels(picture, 4, palette, 0.7);
    expect([...a]).toEqual([...b]);
    for (let i = 3; i < picture.length; i += 4) expect(a[i]).toBe(picture[i]);
    expect(a).not.toBe(picture);
  });
  it("moves the picture's colour toward the palette, further with more strength", () => {
    const d = [0, 0.25, 0.5, 0.75, 1].map((s) => meanColourDistance(gradePixels(picture, 4, palette, s), 4, palette));
    for (let i = 1; i < d.length; i++) expect(d[i]!).toBeLessThan(d[i - 1]!);
  });
  it("keeps lightness: L changes by less than 2 for colours that stay in gamut", () => {
    const t = gradeTargets(palette)!;
    for (const c of [[128, 128, 128], [200, 180, 160], [90, 110, 130], [60, 60, 60]] as [number, number, number][]) {
      const out = gradeColor(c, t, 1);
      expect(Math.abs(rgbToLab(out)[0] - rgbToLab(c)[0])).toBeLessThan(2);
    }
  });
  it("pulls a mid grey exactly MAX_PULL of the way to the mid target at full strength", () => {
    const t = gradeTargets(palette)!;
    const grey: [number, number, number] = [119, 119, 119]; // L ≈ 50
    const [L, a, b] = rgbToLab(grey);
    const [ta, tb] = tintAt(L, t);
    const out = rgbToLab(gradeColor(grey, t, 1));
    expect(out[1]).toBeCloseTo(a + (ta - a) * MAX_PULL, 0);
    expect(out[2]).toBeCloseTo(b + (tb - b) * MAX_PULL, 0);
  });
  it("works on 3-channel buffers too", () => {
    const rgb = Uint8Array.from([128, 128, 128, 220, 30, 30]);
    const out = gradePixels(rgb, 3, palette, 1);
    expect(out).toHaveLength(6);
    expect([...out]).not.toEqual([...rgb]);
  });
});
