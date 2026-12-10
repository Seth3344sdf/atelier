import { describe, expect, it } from "vitest";
import { aggregatePalette, aggregateTaste, cosineSim, selectReferences, shouldRebuild, weightedCentroid, weightOf, type TasteSourceAsset } from "@/lib/taste/aggregate";
import { heuristicBrief } from "@/lib/providers/llm";
import { hexDeltaE } from "@atelier/shared";

function vec(i: number, noise = 0): number[] {
  return Array.from({ length: 16 }, (_, k) => (k === i ? 1 : 0) + noise * ((k * 7 + i) % 3) * 0.05);
}

const kit = { brand_name: "Sol", industry: "swimwear", colors: [], fonts: [{ family: "Fraunces" }], do_list: [], dont_list: ["no neon"] };

function asset(id: string, wc: TasteSourceAsset["weightClass"], hexes: string[], e: number[] | null, mood = ["calm"]): TasteSourceAsset {
  return {
    id,
    weightClass: wc,
    palette: hexes.map((h) => ({ hex: h, proportion: 1 / hexes.length })),
    embedding: e,
    analysis: { mood, subjects: ["product"], style_keywords: ["minimal"], lighting: "soft light", composition: "centred" },
  };
}

describe("taste aggregation", () => {
  it("weights brand-owned 2x, approved 1.5x, inspiration 1x, rejected 0", () => {
    expect(weightOf("brand")).toBe(2);
    expect(weightOf("approved")).toBe(1.5);
    expect(weightOf("inspiration")).toBe(1);
    expect(weightOf("rejected")).toBe(0);
  });

  it("palette reflects the dominant input colours and assigns roles", () => {
    const assets = [
      ...Array.from({ length: 10 }, (_, i) => asset(`b${i}`, "brand", ["#1e5aa8", "#f2efe9"], vec(0))),
      ...Array.from({ length: 5 }, (_, i) => asset(`i${i}`, "inspiration", ["#f28c28", "#f2efe9"], vec(1))),
    ];
    const pal = aggregatePalette(assets, kit);
    const primary = pal.find((p) => p.role === "primary")!;
    expect(hexDeltaE(primary.hex, "#1e5aa8")).toBeLessThan(10);
    expect(pal.some((p) => p.role === "neutral" && hexDeltaE(p.hex, "#f2efe9") < 10)).toBe(true);
    expect(pal.some((p) => hexDeltaE(p.hex, "#f28c28") < 12)).toBe(true);
  });

  it("pins brand-kit colours with their roles", () => {
    const pal = aggregatePalette([asset("a", "inspiration", ["#333333"], null)], { ...kit, colors: [{ hex: "#ff0066", role: "accent" }] });
    expect(pal.find((p) => p.hex === "#ff0066")?.role).toBe("accent");
  });

  it("centroid is the weighted mean direction", () => {
    const c = weightedCentroid([asset("a", "brand", [], vec(0)), asset("b", "inspiration", [], vec(1)), asset("r", "rejected", [], vec(2))])!;
    expect(c[0]).toBeGreaterThan(c[1]!);
    expect(c[2]).toBeCloseTo(0, 5);
  });

  it("references are representative and diverse, between 8 and 14", () => {
    const assets = [
      ...Array.from({ length: 20 }, (_, i) => asset(`a${i}`, "inspiration", [], vec(0, i))),
      ...Array.from({ length: 20 }, (_, i) => asset(`b${i}`, "brand", [], vec(1, i))),
    ];
    const centroid = weightedCentroid(assets);
    const refs = selectReferences(assets, centroid);
    expect(refs.length).toBeGreaterThanOrEqual(8);
    expect(refs.length).toBeLessThanOrEqual(14);
    expect(refs.some((r) => r.startsWith("a"))).toBe(true);
    expect(refs.some((r) => r.startsWith("b"))).toBe(true);
  });

  it("aggregates mood and captures rejected-only patterns for the negative brief", () => {
    const assets = [
      ...Array.from({ length: 6 }, (_, i) => asset(`b${i}`, "brand", ["#1e5aa8"], vec(0), ["serene", "calm"])),
      asset("r1", "rejected", ["#00ff00"], vec(3), ["chaotic"]),
    ];
    const agg = aggregateTaste(assets, kit);
    expect(agg.mood[0]!.term).toMatch(/serene|calm/);
    expect(agg.rejectedPatterns).toContain("chaotic");
    expect(agg.sourceCount).toBe(6);
    expect(cosineSim(agg.centroid!, vec(0))).toBeGreaterThan(0.99);
  });

  it("never lists a term as both brand mood and avoid", () => {
    const assets = [
      ...Array.from({ length: 8 }, (_, i) => asset(`b${i}`, "brand", ["#c2512f"], vec(0), ["calm", "warm", "muted", "grounded", "minimal"])),
      asset("i1", "inspiration", ["#222222"], vec(1), ["moody", "dramatic"]),
      ...Array.from({ length: 3 }, (_, i) => asset(`r${i}`, "rejected", ["#00ff66"], vec(3), ["moody", "dramatic", "energetic", "calm"])),
    ];
    const agg = aggregateTaste(assets, kit);
    const mood = agg.mood.map((m) => m.term);
    expect(mood).toContain("calm");
    expect(mood).not.toContain("dramatic");
    expect(agg.rejectedPatterns).toContain("dramatic");
    expect(agg.rejectedPatterns).not.toContain("calm");
    for (const t of agg.rejectedPatterns) expect(mood).not.toContain(t);
  });

  it("rebuild thresholds: first at 15, then every 10 or on feedback", () => {
    expect(shouldRebuild({ assetCount: 14, lastSourceCount: null, newFeedbackSinceLast: 0 })).toBe(false);
    expect(shouldRebuild({ assetCount: 15, lastSourceCount: null, newFeedbackSinceLast: 0 })).toBe(true);
    expect(shouldRebuild({ assetCount: 24, lastSourceCount: 15, newFeedbackSinceLast: 0 })).toBe(false);
    expect(shouldRebuild({ assetCount: 25, lastSourceCount: 15, newFeedbackSinceLast: 0 })).toBe(true);
    expect(shouldRebuild({ assetCount: 16, lastSourceCount: 15, newFeedbackSinceLast: 1 })).toBe(true);
  });

  it("heuristic brief is 120-200 words and carries the don'ts", () => {
    const b = heuristicBrief({ brandName: "Sol", industry: "swimwear", palette: [{ hex: "#1e5aa8", role: "primary", weight: 1 }], mood: ["calm"], subjects: ["swimsuit"], styleKeywords: ["minimal"], lighting: ["soft light"], composition: ["centred"], doList: [], dontList: ["no neon"], rejectedPatterns: ["chaotic"], fonts: [] });
    const words = b.style_brief.split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(120);
    expect(words).toBeLessThanOrEqual(200);
    expect(b.negative_brief).toContain("no neon");
    expect(b.negative_brief).toContain("chaotic");
  });
});
