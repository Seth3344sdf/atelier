/** Creative director: set review, export check, repetition, rejection reasons, rejection risk, trends, documents. Pure logic. */
import { describe, expect, it } from "vitest";
import { exportCheck, MAX_SUGGESTIONS, MIN_PATTERN_IMAGES, MIN_SET_IMAGES, overlayMetrics, rejectionGroups, rejectionRisk, repetitivePatterns, RISK_MIN, risingTerms, setOutliers, TREND, type PastDecision, type SetImage } from "@/lib/director/analysis";
import { conceptCost, conceptPrompt, deliverablesFor, localConcept, localShootBrief, localStrategy, conceptSchema, shootBriefSchema, strategySchema } from "@/lib/director/documents";
import { localDirection, type DirectorTaste } from "@/lib/director/directions";
import type { FitExplanation } from "@/lib/taste/explain";

const WARM = [{ hex: "#c9632b", proportion: 0.5 }, { hex: "#e0a060", proportion: 0.3 }, { hex: "#f2d9b0", proportion: 0.2 }];
const COOL_DARK = [{ hex: "#0b1a2e", proportion: 0.6 }, { hex: "#1f4e79", proportion: 0.3 }, { hex: "#23344a", proportion: 0.1 }];
const img = (id: string, o: Partial<SetImage> = {}): SetImage => ({ id, palette: WARM, embedding: [1, 0.1, 0.2, 0.1], analysis: { composition: "centred subject", lighting: "soft window light", subjects: ["bread"], style_keywords: ["matte"] }, tags: [], subject_area: 0.3, ...o });

describe("review as a set", () => {
  it("needs a minimum number of images", () => {
    const r = setOutliers([img("a"), img("b")]);
    expect(r.enough).toBe(false);
    expect(r.summary).toContain(String(MIN_SET_IMAGES));
  });
  it("finds nothing in a consistent set and says what was measured", () => {
    const r = setOutliers(["a", "b", "c", "d", "e"].map((id) => img(id)));
    expect(r.findings).toHaveLength(0);
    expect(r.measured).toEqual(expect.arrayContaining(["palette", "light", "crop", "look"]));
  });
  it("flags the cool, dark image by palette and light, and says what to change", () => {
    const r = setOutliers([img("a"), img("b"), img("c"), img("d"), img("odd", { palette: COOL_DARK })]);
    const odd = r.findings.filter((f) => f.asset_id === "odd");
    expect(odd.map((f) => f.dimension)).toEqual(expect.arrayContaining(["palette", "light"]));
    expect(r.findings.every((f) => f.asset_id === "odd" && f.change.length > 5)).toBe(true);
    expect(r.summary).toMatch(/^1 of 5/);
  });
  it("flags a crop that is much tighter, a different finish, and an embedding outlier", () => {
    const tight = setOutliers([img("a"), img("b"), img("c"), img("d"), img("tight", { subject_area: 0.8 })]);
    expect(tight.findings).toEqual([expect.objectContaining({ asset_id: "tight", dimension: "crop" })]);
    const glossy = setOutliers([img("a"), img("b"), img("c"), img("d"), img("g", { analysis: { style_keywords: ["glossy"] } })]);
    expect(glossy.findings).toEqual([expect.objectContaining({ asset_id: "g", dimension: "finish" })]);
    const look = setOutliers([img("a"), img("b"), img("c"), img("d"), img("far", { embedding: [0.05, 1, 0.1, 0.9] })]);
    expect(look.findings).toEqual([expect.objectContaining({ asset_id: "far", dimension: "look" })]);
  });
  it("does not judge a dimension it cannot measure", () => {
    const r = setOutliers(["a", "b", "c", "d"].map((id) => img(id, { subject_area: null, embedding: null })));
    expect(r.measured).not.toContain("crop");
    expect(r.measured).not.toContain("look");
  });
});

describe("before you export", () => {
  const presets = [{ id: "ig_square", label: "Square", width: 1080, height: 1080 }, { id: "story", label: "Story", width: 1080, height: 1920 }, { id: "display_728x90", label: "Leaderboard", width: 728, height: 90 }];
  const wide = { id: "a", width: 1600, height: 900, subject: { x: 0.05, y: 0.2, width: 0.9, height: 0.6 }, brand_match: 0.8 };
  it("returns nothing for a safe export", () => {
    const r = exportCheck({ assets: [{ ...wide, subject: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 } }], presets: [presets[0]!], fit: "smart", overlay: null });
    expect(r.suggestions).toHaveLength(0);
    expect(r.checked).toEqual({ files: 1, images: 1, with_subject: 1, with_brand_score: 1 });
  });
  it("warns that 'always crop' cuts a wide subject and offers Smart fit", () => {
    const r = exportCheck({ assets: [wide], presets, fit: "crop", overlay: null });
    const crop = r.suggestions.find((s) => s.kind === "crop")!;
    expect(crop.fix).toEqual({ fit: "smart", label: "Use Smart fit" });
    expect(crop.title).toMatch(/cuts into the subject in \d+ file/);
  });
  it("warns when the headline is longer than the narrowest size fits, with the number that fits", () => {
    const text = "A very long headline that will certainly not fit on a small square at all, no";
    const r = exportCheck({ assets: [{ ...wide, subject: null }], presets: [presets[0]!], fit: "smart", overlay: { text, text_position: "center" } });
    const m = overlayMetrics(1080, 1080, "center");
    const fits = Math.floor((1080 * 0.94) / (m.size * 0.58));
    expect(text.length).toBeGreaterThan(fits);
    expect(r.suggestions[0]!.kind).toBe("legibility");
    expect(r.suggestions[0]!.detail).toContain(`About ${fits} characters`);
    expect(r.note).toMatch(/no detected subject/);
  });
  it("warns when a bottom headline sits under the story interface and offers to move it", () => {
    const r = exportCheck({ assets: [{ ...wide, subject: null }], presets: [presets[1]!], fit: "smart", overlay: { text: "New season", text_position: "bottom" } });
    expect(r.suggestions.find((s) => s.kind === "safe_area")!.fix).toEqual({ text_position: "center", label: "Move the headline to the centre" });
  });
  it("flags low brand match with the count, and never returns more than three", () => {
    const r = exportCheck({ assets: [{ ...wide, brand_match: 0.3 }, { ...wide, id: "b", brand_match: 0.9 }, { ...wide, id: "c", brand_match: null }], presets, fit: "crop", overlay: { text: "A very long headline that will certainly not fit on a leaderboard at all, not even close to it", text_position: "bottom" } });
    expect(r.suggestions.length).toBeLessThanOrEqual(MAX_SUGGESTIONS);
    const only = exportCheck({ assets: [{ ...wide, subject: null, brand_match: 0.3 }, { ...wide, id: "b", subject: null, brand_match: 0.9 }, { ...wide, id: "c", subject: null, brand_match: null }], presets: [presets[0]!], fit: "smart", overlay: null });
    expect(only.suggestions[0]!.title).toMatch(/^1 of 2 images/);
  });
});

describe("repetitive patterns", () => {
  const dark = [{ hex: "#0a0a0a", proportion: 0.8 }, { hex: "#333333", proportion: 0.2 }];
  it("says not enough below the minimum", () => {
    const r = repetitivePatterns([img("a"), img("b")]);
    expect(r.enough).toBe(false);
    expect(r.headline).toContain(String(MIN_PATTERN_IMAGES));
  });
  it("counts exactly and suggests one way to vary", () => {
    const list = [...Array.from({ length: 8 }, (_, i) => img(`d${i}`, { palette: dark, analysis: { composition: "centred subject" } })), img("x", { palette: WARM, analysis: { composition: "off-centre subject" } }), img("y", { palette: WARM, analysis: { composition: "asymmetrical" } })];
    const r = repetitivePatterns(list);
    expect(r.headline).toBe("8 of your last 10 are centred and dark.");
    expect(r.patterns.find((p) => p.attribute === "key")).toMatchObject({ value: "dark", count: 8, of: 10 });
    expect(r.suggestion).toBeTruthy();
  });
  it("reports no repetition when nothing reaches the share", () => {
    const list = Array.from({ length: 10 }, (_, i) => img(`m${i}`, { palette: i % 2 ? dark : WARM, analysis: { composition: i % 2 ? "centred" : "off-centre", subjects: [`s${i}`] } }));
    expect(repetitivePatterns(list).patterns).toHaveLength(0);
  });
});

describe("why designs were rejected", () => {
  const e = (id: string, reason: string | null) => ({ id, asset_id: `a${id}`, reason, decision: "rejected" as const, actor_kind: "client" as const });
  it("groups by reason, counts, and suggests a rule only when two reasons support it", () => {
    const r = rejectionGroups([e("1", "Too dark, can't see the product"), e("2", "way too dark for us"), e("3", "The colours are too saturated"), e("4", "Feels cluttered"), e("5", null), e("6", "hmm")]);
    expect(r.total).toBe(6);
    expect(r.with_reason).toBe(5);
    const light = r.groups.find((g) => g.key === "light")!;
    expect(light.count).toBe(2);
    expect(light.suggested_rule).toEqual({ dimension: "lighting", text: "Never leave the subject dark or underlit" });
    expect(r.groups.find((g) => g.key === "colour")!.suggested_rule).toBeNull();
    expect(r.groups.find((g) => g.key === "other")!.count).toBe(1);
    expect(r.groups.reduce((n, g) => n + g.count, 0)).toBe(r.with_reason);
  });
  it("is not enough with fewer than three reasons", () => {
    expect(rejectionGroups([e("1", "too dark")]).enough).toBe(false);
  });
});

describe("what a client may reject", () => {
  const near = [1, 0, 0, 0];
  const far = [0, 1, 0, 0];
  const past = (n: number, decision: "approved" | "rejected", embedding: number[], reason: string | null = null): PastDecision[] => Array.from({ length: n }, (_, i) => ({ asset_id: `${decision}-${i}-${embedding.join("")}`, decision, reason, embedding }));
  const fit = (score: number, rules: number, never = false): FitExplanation => ({ score, reasons: [], caution: never ? { kind: "never", text: "It shows hard flash.", strength: 1 } : null, thin: false, source: "local", basis: { rules, colours: 3, pairs: 0 } });
  it("says not enough history below the thresholds, with the counts", () => {
    const r = rejectionRisk({ id: "x", embedding: near }, past(2, "rejected", near), null);
    expect(r.risk).toBeNull();
    expect(r.reason).toContain(`needs ${RISK_MIN.decisions} with ${RISK_MIN.rejections}`);
    expect(r.evidence).toMatchObject({ decisions: 2, rejections: 2 });
  });
  it("flags high when most similar past images were rejected, citing the counts and a reason", () => {
    const r = rejectionRisk({ id: "x", embedding: near }, [...past(4, "rejected", near, "too dark"), ...past(6, "approved", far)], null);
    expect(r.risk).toBe("high");
    expect(r.evidence).toMatchObject({ neighbours: 5, neighbours_rejected: 4, decisions: 10, rejections: 4, approvals: 6, common_reason: "too dark" });
    expect(r.reason).toMatch(/4 of the 5 most similar/);
  });
  it("is low when the similar ones were approved", () => {
    expect(rejectionRisk({ id: "x", embedding: far }, [...past(4, "rejected", near), ...past(6, "approved", far)], null).risk).toBe("low");
  });
  it("uses the client profile alone when there is no history; a ruled-out thing is a may, and high only with a low fit", () => {
    expect(rejectionRisk({ id: "x", embedding: near }, [], { name: "Acme", fit: fit(0.8, 5) }).risk).toBe("low");
    expect(rejectionRisk({ id: "x", embedding: near }, [], { name: "Acme", fit: fit(0.4, 5) }).risk).toBe("medium");
    const may = rejectionRisk({ id: "x", embedding: near }, [], { name: "Acme", fit: fit(0.8, 5, true) });
    expect(may.risk).toBe("medium");
    expect(may.reason).toContain("Acme rules out");
    expect(rejectionRisk({ id: "x", embedding: near }, [], { name: "Acme", fit: fit(0.3, 5, true) }).risk).toBe("high");
    expect(rejectionRisk({ id: "x", embedding: near }, [], { name: "Acme", fit: fit(0.2, 5) }).risk).toBe("high");
    expect(rejectionRisk({ id: "x", embedding: near }, [], { name: "Acme", fit: fit(0.8, 1) }).risk).toBeNull();
  });
  it("never counts the image's own past decision", () => {
    const r = rejectionRisk({ id: "self", embedding: near }, [{ asset_id: "self", decision: "rejected", reason: null, embedding: near }], null);
    expect(r.evidence.decisions).toBe(0);
  });
});

describe("what is moving", () => {
  const now = new Date("2026-12-12T00:00:00Z");
  const save = (id: string, daysAgo: number, terms: string[]) => ({ id, created_at: new Date(now.getTime() - daysAgo * 86_400_000), terms });
  it("needs enough recent and earlier saves", () => {
    const r = risingTerms([save("a", 1, ["chrome"])], now);
    expect(r.enough).toBe(false);
    expect(r.note).toContain(String(TREND.minRecent));
  });
  it("finds a term whose share rose, with both counts", () => {
    const saves = [...Array.from({ length: 8 }, (_, i) => save(`r${i}`, 3, i < 5 ? ["chrome", "bread"] : ["bread"])), ...Array.from({ length: 10 }, (_, i) => save(`b${i}`, 60, i < 1 ? ["chrome", "bread"] : ["bread"]))];
    const r = risingTerms(saves, now);
    expect(r.rising).toEqual([expect.objectContaining({ term: "chrome", recent: 5, recent_n: 8, before: 1, before_n: 10 })]);
  });
});

describe("documents", () => {
  const taste: DirectorTaste = { name: "Brand", palette: [{ hex: "#c9632b", weight: 1, role: "primary" }], dimensions: { color: { summary: "", rules: ["Warm amber tones"] }, lighting: { summary: "", rules: ["Soft window light"] }, composition: { summary: "", rules: ["Centred subject"] }, typography: { summary: "", rules: [] }, texture: { summary: "", rules: ["Matte linen"] }, emotion: { summary: "", rules: ["Calm"] }, source: "local" } };
  const c = localDirection("Launch the autumn sourdough range", taste, "aligned");
  const ctx = { brief: "Launch the autumn sourdough range", profile: "Brand", never: ["hard flash"], channels: ["instagram", "pinterest"], reference_asset_ids: [], campaign: "Autumn" };
  it("the local photoshoot brief is complete and lists real sizes", () => {
    const b = localShootBrief(c, ctx);
    expect(shootBriefSchema.safeParse(b).success).toBe(true);
    expect(b.shot_list).toHaveLength(3);
    expect(b.avoid).toEqual(["hard flash"]);
    expect(b.deliverables).toEqual(deliverablesFor(["instagram", "pinterest"]));
    expect(b.deliverables.some((d) => d.includes("1080×1350"))).toBe(true);
  });
  it("the local strategy does not invent an audience", () => {
    const s = localStrategy(c, ctx);
    expect(strategySchema.safeParse(s).success).toBe(true);
    expect(s.audience).toMatch(/Not stated in the brief/);
    expect(s.formats[0]).toMatch(/^Instagram:/);
  });
  it("the local concept has copy lines and a storyboard that ends on a held frame; cost is one credit per hero, capped", () => {
    const k = localConcept(c, ctx.brief);
    expect(conceptSchema.safeParse(k).success).toBe(true);
    expect(k.storyboard[k.storyboard.length - 1]!.motion).toBe("Hold");
    expect(conceptPrompt(c, ctx.brief)).toContain(c.name);
    expect([conceptCost(0), conceptCost(3), conceptCost(9)]).toEqual([0, 3, 4]);
  });
});
