import { describe, expect, it } from "vitest";
import { assemblePrompt, brandMatch, pickReferences } from "@/lib/taste/prompt";

const taste = {
  style_brief: "Sun-washed minimalism with sandy neutrals and a single coral accent.",
  negative_brief: "neon colours, cluttered layouts",
  palette: [
    { hex: "#e8d5b7", role: "primary", weight: 0.4 },
    { hex: "#2f4858", role: "secondary", weight: 0.3 },
    { hex: "#ff6f59", role: "accent", weight: 0.1 },
    { hex: "#f7f4ef", role: "neutral", weight: 0.2 },
  ],
  composition: { rules: ["Single hero object, centred", "Generous negative space"] },
  lighting: { rules: ["Late-afternoon golden light"] },
  reference_asset_ids: ["a", "b", "c"],
};
const kit = { brand_name: "Sol", do_list: ["Show the product in use"], dont_list: ["No stock-photo smiles", "Neon colours"], fonts: [{ family: "Fraunces" }] };

describe("prompt assembly", () => {
  it("includes user prompt, brief, palette hex codes, rules, do's and don'ts", () => {
    const p = assemblePrompt({ userPrompt: "our product on a beach", mode: "generate", taste, kit, size: { label: "Instagram post", width: 1080, height: 1350 } });
    expect(p.finalPrompt).toContain("our product on a beach");
    expect(p.finalPrompt).toContain("for Sol");
    expect(p.finalPrompt).toContain("Sun-washed minimalism");
    expect(p.finalPrompt).toContain("#E8D5B7");
    expect(p.finalPrompt).toContain("accent #FF6F59");
    expect(p.finalPrompt).toContain("Single hero object, centred");
    expect(p.finalPrompt).toContain("Late-afternoon golden light");
    expect(p.finalPrompt).toContain("Show the product in use");
    expect(p.finalPrompt).toContain("1080×1350");
    expect(p.negativePrompt).toContain("cluttered layouts");
    expect(p.negativePrompt).toContain("no stock-photo smiles");
    // dedupe case-insensitively ("neon colours" from brief and kit)
    expect(p.negativePrompt.match(/neon colours/g)).toHaveLength(1);
  });
  it("describes the frame, not the platform, and asks for no stray lettering", () => {
    // Told "Instagram post", image models draw the app's interface into the picture; told the
    // brand name, they print it on the product.
    const p = assemblePrompt({ userPrompt: "a perfume bottle on velvet", mode: "generate", taste, kit, size: { label: "Instagram post", width: 1080, height: 1350 } });
    expect(p.finalPrompt).not.toContain("Instagram");
    expect(p.finalPrompt).toContain("one full-bleed portrait image, 1080×1350px");
    expect(p.finalPrompt).toContain("no app interface");
    expect(p.finalPrompt).toContain("Lettering: add no words, letters, logos or brand names unless the task asks for them.");
  });
  it("can ignore the taste profile", () => {
    const p = assemblePrompt({ userPrompt: "x y z", mode: "generate", taste, kit, useTaste: false });
    expect(p.finalPrompt).not.toContain("Sun-washed");
    expect(p.negativePrompt).toContain("no stock-photo smiles");
  });
  it("works without a taste profile", () => {
    const p = assemblePrompt({ userPrompt: "make it pop", mode: "edit", taste: null, kit: { brand_name: null, do_list: [], dont_list: [] } });
    expect(p.finalPrompt).toMatch(/^Task: Edit the first attached image/);
    expect(p.negativePrompt).toBe("");
  });
  it("references: user-selected first, deduped, max 10", () => {
    expect(pickReferences(["x", "a"], ["a", "b", "c"])).toEqual(["x", "a", "b", "c"]);
    expect(pickReferences([], Array.from({ length: 20 }, (_, i) => `r${i}`))).toHaveLength(10);
  });
});

describe("brand match", () => {
  it("scores palette-identical outputs high and off-palette low", () => {
    const on = brandMatch({ embedding: null, palette: [{ hex: "#e8d5b7", proportion: 0.6 }, { hex: "#2f4858", proportion: 0.4 }] }, { centroid: null, palette: taste.palette });
    const off = brandMatch({ embedding: null, palette: [{ hex: "#00ff00", proportion: 0.7 }, { hex: "#ff00ff", proportion: 0.3 }] }, { centroid: null, palette: taste.palette });
    expect(on.score).toBeGreaterThan(0.9);
    expect(on.flagged).toBe(false);
    expect(off.score).toBeLessThan(0.4);
    expect(off.flagged).toBe(true);
  });
  it("blends embedding similarity when available", () => {
    const c = [1, 0, 0];
    const m = brandMatch({ embedding: [1, 0, 0], palette: [{ hex: "#e8d5b7", proportion: 1 }] }, { centroid: c, palette: taste.palette });
    expect(m.embeddingScore).toBe(1);
    expect(m.score).toBeGreaterThan(0.95);
    const far = brandMatch({ embedding: [0, 1, 0], palette: [{ hex: "#e8d5b7", proportion: 1 }] }, { centroid: c, palette: taste.palette });
    expect(far.embeddingScore).toBe(0);
    expect(far.score).toBeCloseTo(0.4, 1);
  });
});

describe("local preview caption", () => {
  it("shows the user's instruction, not the assembled prompt header", async () => {
    const { previewCaption } = await import("@/lib/providers/image");
    expect(previewCaption("Task: Create an original, on-brand image for Solace: A vase on a beach, golden hour\nStyle: …")).toBe("A vase on a beach");
    expect(previewCaption("Just a plain prompt. More")).toBe("Just a plain prompt");
  });
});
