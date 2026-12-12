/** Creative director: directions, fit scores, the recommendation and designer/client disagreements. Pure logic, no database. */
import { describe, expect, it } from "vitest";
import type { TastePaletteEntry } from "@atelier/shared";
import type { TasteDimensions } from "@/lib/taste/model";
import { anchorContent, directionAsTaste, disagreementPoints, flippableRules, localDirection, localDirections, rankDirections, rulesOf, scoreDirection, settingsFor, type DirectorTaste, type HistoryImage } from "@/lib/director/directions";
import { directionContentSchema, HISTORY_SWING, MIN_DECISIONS_FOR_HISTORY, MIN_RULES_FOR_SCORE } from "@/lib/director/model";

function dims(over: Partial<Record<"color" | "lighting" | "composition" | "typography" | "texture" | "emotion", string[]>>): TasteDimensions {
  const d = (rules: string[] = []) => ({ summary: "", rules });
  return { color: d(over.color), lighting: d(over.lighting), composition: d(over.composition), typography: d(over.typography), texture: d(over.texture), emotion: d(over.emotion), source: "local" };
}
const palette: TastePaletteEntry[] = [{ hex: "#c9632b", weight: 0.5, role: "primary" }, { hex: "#f2d9b0", weight: 0.3, role: "neutral" }, { hex: "#3a2a1c", weight: 0.2, role: "accent" }];
const brand: DirectorTaste = {
  name: "Brand", palette,
  dimensions: dims({
    color: ["Warm amber and cream tones", "Muted, earthy colour"],
    lighting: ["Soft window light from the side", "Never use hard flash"],
    composition: ["Centred subject with quiet space around it", "Close, tight framing on the product"],
    texture: ["Matte linen and unglazed ceramic"],
    emotion: ["Calm and unhurried"],
  }),
  references: [{ id: "11111111-1111-4111-8111-111111111111", caption: "bread on linen" }],
};
const BRIEF = "Launch the autumn sourdough range";

describe("local directions", () => {
  const three = localDirections(BRIEF, brand);
  it("are three, in the order aligned, variation, experimental, and valid as stored content", () => {
    expect(three.map((d) => d.kind)).toEqual(["aligned", "variation", "experimental"]);
    for (const d of three) expect(directionContentSchema.safeParse(d.content).success).toBe(true);
    expect(new Set(three.map((d) => d.content.name)).size).toBe(3);
  });
  it("aligned keeps every rule; variation departs from one; experimental from several", () => {
    expect(three[0]!.content.departs).toHaveLength(0);
    expect(three[0]!.content.follows).toHaveLength(rulesOf(brand).length);
    expect(three[1]!.content.departs).toHaveLength(1);
    expect(three[2]!.content.departs.length).toBeGreaterThanOrEqual(2);
  });
  it("ties every recommendation to a real rule or a reference image", () => {
    const texts = new Set(rulesOf(brand).map((r) => r.text));
    for (const d of three) for (const r of Object.values(d.content.recommendations).flat()) expect(Boolean((r.rule && texts.has(r.rule)) || r.asset_id)).toBe(true);
  });
  it("gives each shot photography settings", () => {
    for (const s of three[0]!.content.shots) for (const k of ["lens", "aperture", "light_setup", "time_of_day", "styling"] as const) expect(s[k].length).toBeGreaterThan(3);
  });
  it("offset gives different directions for 'three more'", () => {
    const more = localDirections(BRIEF, brand, 1);
    expect(more[1]!.content.name).not.toBe(three[1]!.content.name);
    expect(more[1]!.content.departs[0]!.rule).not.toBe(three[1]!.content.departs[0]!.rule);
  });
  it("push goes one step further than the direction it starts from", () => {
    const pushed = localDirection(BRIEF, brand, "variation", 3, three[1]!.content);
    expect(pushed.departs.length).toBe(three[1]!.content.departs.length + 1);
    expect(pushed.name).toContain("further");
  });
  it("still writes a variation for a profile whose rules name no opposing quality", () => {
    const plain: DirectorTaste = { name: "Plain", palette: [], dimensions: dims({ composition: ["Product on a table", "One object per frame", "Leave room for a headline"] }) };
    expect(flippableRules(plain)).toHaveLength(0);
    const v = localDirection(BRIEF, plain, "variation");
    expect(directionContentSchema.safeParse(v).success).toBe(true);
    expect(v.idea).toMatch(/one deliberate change/);
  });
});

describe("fit score and recommendation", () => {
  const three = localDirections(BRIEF, brand).map((d) => d.content);
  it("scores aligned above variation above experimental and recommends the aligned one", () => {
    const { fits, recommended } = rankDirections(three, brand);
    expect(recommended).toBe(0);
    expect(fits[0]!.score!).toBeGreaterThan(fits[1]!.score!);
    expect(fits[1]!.score!).toBeGreaterThan(fits[2]!.score!);
    expect(fits[0]!.would_change.length).toBeGreaterThan(0);
    expect(fits[1]!.would_change).toHaveLength(0);
  });
  it("names the rules it rests on, and the ones it steps away from", () => {
    const fit = scoreDirection(three[2]!, brand);
    const texts = new Set(rulesOf(brand).map((r) => r.text));
    expect(fit.reasons.some((r) => r.kind === "departs")).toBe(true);
    for (const r of fit.reasons.filter((x) => x.kind === "follows" || x.kind === "departs")) expect(texts.has(r.rule!)).toBe(true);
    expect(fit.basis.followed + fit.basis.departed).toBeLessThanOrEqual(fit.basis.rules);
  });
  it("catches a contradiction the direction did not declare (compareTastes)", () => {
    const sneaky = { ...three[0]!, follows: [], departs: [], recommendations: { ...three[0]!.recommendations, lighting: [{ text: "Hard direct flash from the camera", rule: null, dimension: null, asset_id: null }] } };
    const fit = scoreDirection(sneaky, brand);
    expect(fit.basis.departed).toBeGreaterThanOrEqual(1);
    expect(fit.reasons.some((r) => r.kind === "departs" && /flash|light/i.test(r.rule ?? ""))).toBe(true);
  });
  it("gives no score below the minimum number of rules, and says why", () => {
    const thin: DirectorTaste = { name: "New", palette: [], dimensions: dims({ lighting: ["Soft light"] }) };
    const { fits, recommended } = rankDirections(localDirections(BRIEF, thin).map((d) => d.content), thin);
    expect(recommended).toBe(-1);
    expect(fits.every((f) => f.score === null)).toBe(true);
    expect(fits[0]!.would_change[0]).toContain(String(MIN_RULES_FOR_SCORE));
  });
  it("counts past decisions only from the threshold, and moves the score by at most the swing", () => {
    const few: HistoryImage[] = Array.from({ length: MIN_DECISIONS_FOR_HISTORY - 1 }, () => ({ decision: "approved", terms: ["soft", "linen", "amber", "calm"] }));
    const base = scoreDirection(three[0]!, brand);
    const withFew = scoreDirection(three[0]!, brand, few);
    expect(withFew.score).toBe(base.score);
    expect(withFew.reasons.find((r) => r.kind === "history")!.text).toMatch(/not counted yet/);
    const many: HistoryImage[] = [...Array.from({ length: 8 }, () => ({ decision: "rejected" as const, terms: ["soft", "window", "linen", "amber", "calm"] })), ...Array.from({ length: 4 }, () => ({ decision: "approved" as const, terms: ["neon", "chrome"] }))];
    const moved = scoreDirection(three[0]!, brand, many);
    expect(moved.basis.history_points).toBeLessThan(0);
    expect(Math.abs(moved.basis.history_points)).toBeLessThanOrEqual(HISTORY_SWING);
    expect(moved.reasons.find((r) => r.kind === "history")!.text).toMatch(/of 8 rejected/);
  });
  it("says which dropped rule would change the recommendation, and that claim is true", () => {
    const two: DirectorTaste = { name: "Two", palette: [], dimensions: dims({ lighting: ["Soft window light"], composition: ["Centred subject"], texture: ["Matte surfaces"], emotion: ["Calm and unhurried"] }) };
    const a = { ...three[0]!, follows: ["Soft window light", "Centred subject", "Calm and unhurried"], departs: [], recommendations: { composition: [], materials: [], lighting: [], environments: [] }, look: "x", idea: "y", palette_use: "z" };
    const b = { ...a, name: "Other", follows: ["Centred subject", "Matte surfaces", "Calm and unhurried"], departs: [{ rule: "Soft window light", dimension: "lighting", instead: "Bare bulb overhead" }] };
    const { fits, recommended } = rankDirections([a, b], two);
    expect(recommended).toBe(0);
    const line = fits[0]!.would_change.find((l) => l.includes("Other"))!;
    expect(line).toContain("Soft window light");
    const without = new Set(["soft window light"]);
    expect(scoreDirection(b, two, [], without).score!).toBeGreaterThan(scoreDirection(a, two, [], without).score!);
  });
});

describe("anchoring Claude's answer", () => {
  it("drops recommendations, follows and departs that do not point at a real rule or reference", () => {
    const c = localDirection(BRIEF, brand, "aligned");
    const dirty = { ...c, palette_hexes: ["#c9632b", "#00ff00"], follows: ["Soft window light from the side", "A rule that does not exist"], departs: [{ rule: "Invented", dimension: null, instead: "x" }],
      recommendations: { ...c.recommendations, lighting: [{ text: "ok", rule: "soft window light from the side", dimension: null, asset_id: null }, { text: "made up", rule: "nope", dimension: null, asset_id: null }, { text: "bad ref", rule: null, dimension: null, asset_id: "22222222-2222-4222-8222-222222222222" }] } };
    const clean = anchorContent(dirty, brand);
    expect(clean.palette_hexes).toEqual(["#c9632b"]);
    expect(clean.follows).toEqual(["Soft window light from the side"]);
    expect(clean.departs).toHaveLength(0);
    expect(clean.recommendations.lighting).toEqual([{ text: "ok", rule: "Soft window light from the side", dimension: "lighting", asset_id: null }]);
  });
  it("turns a direction into a comparable taste with its statements in the right dimensions", () => {
    const t = directionAsTaste(localDirection(BRIEF, brand, "aligned"), brand);
    expect(t.dimensions!.lighting.rules).toContain("Soft window light from the side");
    expect(t.palette.length).toBeGreaterThan(0);
  });
});

describe("photography settings", () => {
  it("follow the qualities asked for", () => {
    expect(settingsFor("hard flash, cool tones", "hero").light_setup).toMatch(/hard/);
    expect(settingsFor("soft warm light", "hero").time_of_day).toMatch(/afternoon/i);
    expect(settingsFor("anything", "detail").lens).toMatch(/macro/);
  });
});

describe("designer and client", () => {
  const client: DirectorTaste = { name: "Client", palette, dimensions: dims({ lighting: ["Hard direct flash"], composition: ["Centred subject with quiet space around it"], color: ["Warm amber and cream tones"] }) };
  it("lists each contradiction with a decision to make first, and which directions take which side", () => {
    const three = localDirections(BRIEF, brand).map((d) => d.content);
    const points = disagreementPoints(brand, client, three);
    expect(points.length).toBeGreaterThanOrEqual(1);
    const light = points.find((p) => p.dimension === "lighting")!;
    expect(light.decide).toMatch(/before production/);
    expect(light.decide).toContain("Brand");
    expect(light.decide).toContain("Client");
    expect(light.touches.some((t) => t.side === "designer")).toBe(true);
  });
  it("is empty when the two agree", () => {
    expect(disagreementPoints(brand, brand)).toHaveLength(0);
  });
});
