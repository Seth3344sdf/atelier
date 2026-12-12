/** Taste advanced: the pure logic (preference model, explanations, drift, conflicts, compare, blend, ranking, timeline, translation). No database. */
import { describe, expect, it } from "vitest";
import type { TastePaletteEntry } from "@atelier/shared";
import type { TasteDimensions } from "@/lib/taste/model";
import { applyCorrections, deriveAttributes, paletteStats, statsOf, type TasteImage } from "@/lib/taste/features";
import { axisSides, isNegativeRule, ruleConflict, textSimilarity } from "@/lib/taste/text";
import { buildComparisons, fitPreferenceModel, isHeldOut, predictByBrandMatch, predictChoice, explainWeights, MIN_TRAIN_PAIRS, type ChoiceSet } from "@/lib/taste/preference-model";
import { explainFitLocal, type FitTaste } from "@/lib/taste/explain";
import { blendTastes, compareTastes, type ComparableTaste } from "@/lib/taste/compare";
import { detectDrift, DRIFT_MIN_LIKES } from "@/lib/taste/drift";
import { findConflicts } from "@/lib/taste/conflicts";
import { rankRecommendations, type RankCandidate } from "@/lib/taste/rank";
import { describeChange, diffVersions, evaluateVersion } from "@/lib/taste/timeline";
import { categoryForPrompt, translateLocal, translationForPrompt } from "@/lib/taste/translate";
import { assemblePrompt } from "@/lib/taste/prompt";
import { parseSettings } from "@/lib/taste/settings";

const WARM = ["#c9632b", "#e0a060", "#f2d9b0"];
const COOL = ["#1f4e79", "#5b8db8", "#cfe0ee"];
const vec = (a: number, b: number) => [a, b, 0.2, 0.1];

function img(id: string, o: { warm?: boolean; light?: string; mood?: string[]; subjects?: string[]; brand?: number; style?: string[] } = {}): TasteImage {
  const warm = o.warm ?? true;
  return {
    id,
    palette: (warm ? WARM : COOL).map((hex, i) => ({ hex, proportion: [0.5, 0.3, 0.2][i]! })),
    embedding: warm ? vec(1, 0.1) : vec(0.1, 1),
    analysis: { lighting: o.light ?? (warm ? "soft window light" : "hard direct flash"), composition: "centred subject", mood: o.mood ?? (warm ? ["calm"] : ["energetic"]), subjects: o.subjects ?? ["bottle"], style_keywords: o.style ?? (warm ? ["matte", "linen"] : ["glossy", "chrome"]) },
    brand_match: o.brand ?? 0.5,
  };
}

function dims(over: Partial<Record<"color" | "lighting" | "composition" | "typography" | "texture" | "emotion", string[]>>): TasteDimensions {
  const d = (rules: string[] = []) => ({ summary: "", rules });
  return { color: d(over.color), lighting: d(over.lighting), composition: d(over.composition), typography: d(over.typography), texture: d(over.texture), emotion: d(over.emotion), source: "local" };
}
const palette = (hexes: string[]): TastePaletteEntry[] => hexes.map((hex, i) => ({ hex, role: i === 0 ? "primary" : i === hexes.length - 1 ? "accent" : "secondary", weight: 1 / hexes.length }));

/** Six draft sets of four; the picker always takes the warm (or cool) draft. */
function sets(prefix: string, pickWarm: boolean, n = 8): { sets: ChoiceSet[]; images: Map<string, TasteImage> } {
  const images = new Map<string, TasteImage>();
  const out: ChoiceSet[] = [];
  for (let s = 0; s < n; s++) {
    const ids = [0, 1, 2, 3].map((k) => `${prefix}-${s}-${k}`);
    // Brand match deliberately favours the cool draft, so the baseline is wrong for a warm picker.
    ids.forEach((id, k) => images.set(id, img(id, { warm: k === 0, brand: k === 0 ? 0.4 : 0.6 + k * 0.05 })));
    const pick = pickWarm ? ids[0]! : ids[1 + (s % 3)]!;
    out.push({ id: `${prefix}-set-${s}`, shown: ids, picked: [pick], rejected: pickWarm ? [ids[3]!] : [ids[0]!], at: Date.UTC(2026, 10, 1 + s) });
  }
  return { sets: out, images };
}
const NOW = Date.UTC(2026, 11, 12);

describe("text helpers", () => {
  it("finds the side of an axis and real contradictions only", () => {
    expect(axisSides("Soft window light from the left").map((s) => `${s.axis.key}:${s.side}`)).toEqual(["light:a"]);
    expect(axisSides("soft light with one hard edge")).toEqual([]); // names both sides: sits on neither
    expect(isNegativeRule("Never use hard flash")).toBe(true);
    expect(ruleConflict("Soft diffused window light", "Hard direct flash on product")).toMatchObject({ axis: "light" });
    expect(ruleConflict("Use hard flash for products", "Never use hard flash")).toBeTruthy();
    expect(ruleConflict("Never use neon", "Never use gloss")).toBeNull();
    expect(ruleConflict("Soft window light", "Centre the subject")).toBeNull();
    expect(textSimilarity("Soft window light from the left", "Light from a soft window")).toBeGreaterThanOrEqual(0.6);
  });
});

describe("pairwise preference model (addendum 1)", () => {
  it("turns the ledger into comparisons, holds some out, and weighs recent choices more", () => {
    const { sets: s } = sets("a", true);
    const old = buildComparisons({ sets: [{ ...s[0]!, at: Date.UTC(2025, 0, 1) }], points: [] }, NOW);
    const fresh = buildComparisons({ sets: [{ ...s[0]!, at: NOW }], points: [] }, NOW);
    expect(fresh).toHaveLength(3);
    expect(fresh.find((c) => c.loser === "a-0-3")!.weight).toBe(1.5); // beat an explicit rejection
    expect(old[0]!.weight).toBeLessThan(fresh[0]!.weight / 4);
    const all = buildComparisons({ sets: s, points: [] }, NOW);
    const held = all.filter((c) => c.holdout);
    expect(held.length).toBeGreaterThan(0);
    expect(held.length).toBeLessThan(all.length / 2);
    for (const c of all) expect(c.holdout).toBe(isHeldOut(s.find((x) => x.shown.includes(c.winner))!.id, c.winner, c.loser));
    // The ledger at large: liked beats rejected at half weight or less, and is never held out.
    const ledger = buildComparisons({ sets: [], points: [{ assetId: "p", score: 5, at: NOW }, { assetId: "n", score: -4, at: NOW }, { assetId: "z", score: 0, at: NOW }] }, NOW);
    expect(ledger).toEqual([{ winner: "p", loser: "n", weight: 0.5, holdout: false, source: "ledger" }]);
  });

  it("is not fitted on too little evidence", () => {
    const { sets: s, images } = sets("few", true, 1);
    expect(buildComparisons({ sets: s, points: [] }, NOW).length).toBeLessThan(MIN_TRAIN_PAIRS);
    expect(fitPreferenceModel(images, buildComparisons({ sets: s, points: [] }, NOW))).toBeNull();
  });

  it("learns readable weights, never trains on held-out pairs, and beats the baseline here", () => {
    const { sets: s, images } = sets("w", true);
    const comparisons = buildComparisons({ sets: s, points: [] }, NOW);
    const model = fitPreferenceModel(images, comparisons, { palette: palette(WARM) })!;
    expect(model.trainPairs).toBe(comparisons.filter((c) => !c.holdout).length);
    expect(model.holdoutPairs).toBe(comparisons.filter((c) => c.holdout).length);
    expect(model.weights.warmth).toBeGreaterThan(0);
    expect(model.holdoutCorrect).toBe(model.holdoutPairs); // a consistent picker is fully predictable
    expect(model.baselineCorrect).toBe(0); // brand match pointed the other way
    expect(explainWeights(model).length).toBeGreaterThan(0);
    // Same input, same model.
    expect(fitPreferenceModel(images, comparisons, { palette: palette(WARM) })).toEqual(model);
    // Changing only the held-out pairs does not change the fitted weights.
    const flipped = comparisons.map((c) => (c.holdout ? { ...c, winner: c.loser, loser: c.winner } : c));
    expect(fitPreferenceModel(images, flipped, { palette: palette(WARM) })!.weights).toEqual(model.weights);
  });

  it("gives two people with different picks different rankings of the same set", () => {
    const a = sets("u", true);
    const b = sets("u", false);
    const alice = fitPreferenceModel(a.images, buildComparisons({ sets: a.sets, points: [] }, NOW))!;
    const bob = fitPreferenceModel(b.images, buildComparisons({ sets: b.sets, points: [] }, NOW))!;
    const same = [img("x1", { warm: true }), img("x2", { warm: false }), img("x3", { warm: false, mood: ["loud"] })];
    const pa = predictChoice(alice, same)!;
    const pb = predictChoice(bob, same)!;
    expect(pa.predictedId).toBe("x1");
    expect(pb.predictedId).not.toBe("x1");
    expect(pa.ranked.map((r) => r.id)).not.toEqual(pb.ranked.map((r) => r.id));
    // Confidence is a probability, above chance, and pulled toward chance by thin evidence.
    expect(pa.confidence).toBeGreaterThan(1 / 3);
    expect(pa.confidence).toBeLessThan(1);
    expect(pa.ranked.reduce((n, r) => n + r.probability, 0)).toBeCloseTo(1, 1);
  });

  it("falls back to brand match with no claim beyond chance", () => {
    const p = predictByBrandMatch([{ id: "a", brand_match: 0.4 }, { id: "b", brand_match: 0.9 }, { id: "c", brand_match: null }])!;
    expect(p.predictedId).toBe("b");
    expect(p.confidence).toBeCloseTo(1 / 3, 2);
    expect(p.modelVersion).toBe("brand-match-0");
    expect(predictByBrandMatch([{ id: "a" }])).toBeNull();
  });
});

describe("attributes with confidence and corrections (addendum 7)", () => {
  it("measures the palette and labels where each reading came from", () => {
    expect(paletteStats(WARM.map((hex) => ({ hex, proportion: 1 })))!.warmth).toBeGreaterThan(0.15);
    expect(paletteStats(COOL.map((hex) => ({ hex, proportion: 1 })))!.warmth).toBeLessThan(-0.05);
    expect(paletteStats(null)).toBeNull();
    const local = deriveAttributes(img("a"), "local");
    expect(local.find((a) => a.key === "lighting")).toMatchObject({ value: "soft window light", confidence: 0.4, model_version: "local" });
    expect(local.find((a) => a.key === "warmth")).toMatchObject({ value: "warm", confidence: 0.9, model_version: "palette-lab-1" });
    expect(deriveAttributes(img("a"), "claude-x").find((a) => a.key === "lighting")!.confidence).toBe(0.75);
    expect(local.find((a) => a.key === "texture")!.value).toContain("matte");
  });

  it("a correction replaces the model's reading wherever the image is used", () => {
    const fixed = applyCorrections(img("a"), { lighting: "hard direct flash", warmth: "cool", mood: "tense, loud" });
    expect(fixed.analysis!.lighting).toBe("hard direct flash");
    expect(fixed.analysis!.mood).toEqual(["tense", "loud"]);
    expect(statsOf(fixed)!.warmth).toBeLessThan(0);
    expect(applyCorrections(img("a"), {})).toEqual(img("a"));
  });
});

const TASTE: FitTaste = {
  name: "Brand",
  palette: palette(WARM),
  dimensions: dims({ lighting: ["Soft window light from one side"], texture: ["Matte linen and paper surfaces"], emotion: ["Should feel calm and warm"], composition: ["Never crop the product"] }),
  centroid: vec(1, 0.1),
  never: ["neon glossy chrome reflections"],
};

describe("why this fits (A15)", () => {
  it("gives reasons tied to named rules and colours, and one reason it might not fit", () => {
    const fit = explainFitLocal(img("a"), TASTE);
    expect(fit.source).toBe("local");
    expect(fit.reasons.length).toBeGreaterThanOrEqual(2);
    expect(fit.reasons.length).toBeLessThanOrEqual(3);
    const colour = fit.reasons.find((r) => r.kind === "colour")!;
    expect(colour.hex).toBe("#c9632b");
    expect(colour.text).toContain("#C9632B");
    const rule = fit.reasons.find((r) => r.kind === "rule")!;
    expect(TASTE.dimensions![rule.dimension!].rules).toContain(rule.rule);
    expect(rule.text).toContain(rule.rule!);
    expect(fit.caution).toBeTruthy();
    expect(fit.score).toBeGreaterThan(0.7);
    expect(fit.basis).toMatchObject({ rules: 4, colours: 3, pairs: 0 });
    expect(fit.thin).toBe(false);
  });

  it("names what argues against an image that does not fit, and does not pad the reasons", () => {
    const fit = explainFitLocal(img("b", { warm: false }), TASTE);
    expect(fit.score).toBeLessThan(0.5);
    expect(fit.reasons.length).toBeLessThan(2);
    expect(fit.thin).toBe(true);
    expect(fit.caution!.strength).toBeGreaterThan(0.5);
    expect(["never", "rule", "colour"]).toContain(fit.caution!.kind);
  });

  it("uses what past picks say when there is a model", () => {
    const { sets: s, images } = sets("h", true);
    const model = fitPreferenceModel(images, buildComparisons({ sets: s, points: [] }, NOW), { palette: palette(WARM) })!;
    const fit = explainFitLocal(img("a"), { ...TASTE, dimensions: dims({}) }, model);
    expect(fit.reasons.some((r) => r.kind === "history" && r.text.includes(`${model.trainPairs} comparisons`))).toBe(true);
    expect(fit.basis.pairs).toBe(model.trainPairs);
  });

  it("says so when the profile is empty", () => {
    const fit = explainFitLocal(img("a"), { name: "New", palette: [], dimensions: null, centroid: null, never: [] });
    expect(fit.score).toBeNull();
    expect(fit.reasons).toEqual([]);
    expect(fit.caution!.text).toMatch(/no rules yet/);
  });
});

const A: ComparableTaste = { name: "Designer", palette: palette(WARM), dimensions: dims({ lighting: ["Soft window light from one side", "Keep shadows open"], texture: ["Matte linen and paper surfaces"], emotion: ["Should feel calm and warm"] }), mood: [{ term: "calm" }, { term: "warm" }] };
const B: ComparableTaste = { name: "Client", palette: palette([WARM[0]!, COOL[0]!, COOL[1]!]), dimensions: dims({ lighting: ["Hard direct flash on every product", "Keep the shadows open"], texture: ["Glossy chrome surfaces"], emotion: ["Should feel energetic"] }), mood: [{ term: "energetic" }, { term: "warm" }] };

describe("taste compatibility (A18)", () => {
  it("returns a percentage with agreements and disagreements by dimension", () => {
    const c = compareTastes(A, B);
    expect(c.enough).toBe(true);
    expect(c.percent).toBeGreaterThan(10);
    expect(c.percent).toBeLessThan(70);
    expect(c.dimensions.lighting.disagreements).toHaveLength(1);
    expect(c.dimensions.lighting.disagreements[0]).toMatchObject({ a: "Soft window light from one side", b: "Hard direct flash on every product" });
    expect(c.dimensions.lighting.agreements).toEqual([{ a: "Keep shadows open", b: "Keep the shadows open" }]);
    expect(c.dimensions.texture.disagreements).toHaveLength(1);
    expect(c.sharedColours).toEqual([{ a: WARM[0], b: WARM[0], deltaE: 0 }]);
    expect(c.summary).toContain("lighting");
    expect(c.basis).toMatchObject({ rulesA: 4, rulesB: 4, coloursA: 3, coloursB: 3 });
    expect(c.source).toBe("local");
  });

  it("is 100% with itself, symmetric, and honest when there is too little", () => {
    expect(compareTastes(A, A).percent).toBe(100);
    expect(compareTastes(A, B).percent).toBe(compareTastes(B, A).percent);
    const empty = compareTastes(A, { name: "New", palette: [], dimensions: null });
    expect(empty.enough).toBe(false);
    expect(empty.percent).toBeNull();
    expect(empty.summary).toMatch(/Not enough to compare/);
  });
});

describe("blending (A19)", () => {
  const src = (t: ComparableTaste, id: string, weight: number) => ({ id, weight, taste: { ...t, style_brief: `${t.name} brief.`, negative_brief: "neon, clutter" } });

  it("merges rules with their source, resolves conflicts by weight and lists them", () => {
    const r = blendTastes([src(A, "a", 70), src(B, "b", 30)]);
    expect(r.sources).toEqual([{ id: "a", name: "Designer", weight: 0.7 }, { id: "b", name: "Client", weight: 0.3 }]);
    expect(r.dimensions.lighting.rules).toContain("Soft window light from one side");
    expect(r.dimensions.lighting.rules).not.toContain("Hard direct flash on every product");
    expect(r.conflicts).toContainEqual(expect.objectContaining({ dimension: "lighting", kept: { text: "Soft window light from one side", from: "Designer" }, dropped: { text: "Hard direct flash on every product", from: "Client" } }));
    expect(r.rules.find((x) => x.text === "Keep shadows open")!.from).toEqual(["Designer", "Client"]); // shared rule, both named
    expect(r.palette[0]!.hex).toBe(WARM[0]); // in both palettes: heaviest
    expect(r.palette.reduce((n, p) => n + p.weight, 0)).toBeCloseTo(1, 2);
    expect(r.style_brief).toContain("Designer (70%)");
    expect(r.negative_brief).toBe("neon, clutter");
  });

  it("lets the heavier profile win, and refuses fewer than two or more than three", () => {
    const r = blendTastes([src(A, "a", 1), src(B, "b", 3)]);
    expect(r.dimensions.lighting.rules).toContain("Hard direct flash on every product");
    expect(r.conflicts[0]!.kept.from).toBe("Client");
    expect(() => blendTastes([src(A, "a", 1)])).toThrow();
    expect(() => blendTastes([src(A, "a", 1), src(B, "b", 1), src(A, "c", 1), src(B, "d", 1)])).toThrow();
  });
});

describe("changing taste (A16)", () => {
  const profile = { palette: palette(WARM), dimensions: dims({ lighting: ["Soft window light"], emotion: ["Should feel calm"] }), subjects: [{ term: "bottle" }], mood: [{ term: "calm" }], style_brief: "Warm, calm product images." };

  it("stays quiet below the threshold and when nothing moved", () => {
    const few = detectDrift({ recent: Array.from({ length: DRIFT_MIN_LIKES - 1 }, (_, i) => ({ image: img(`c${i}`, { warm: false }), score: 5 })), profile });
    expect(few).toMatchObject({ enough: false, moving: false, headline: null });
    const same = detectDrift({ recent: Array.from({ length: 12 }, (_, i) => ({ image: img(`w${i}`), score: 5 })), profile });
    expect(same.enough).toBe(true);
    expect(same.moving).toBe(false);
  });

  it("notices a palette shift, new recurring subjects and rejected rules", () => {
    const recent = [
      ...Array.from({ length: 10 }, (_, i) => ({ image: img(`c${i}`, { warm: false, subjects: ["skyline"], mood: ["energetic"] }), score: 5 })),
      ...Array.from({ length: 3 }, (_, i) => ({ image: img(`r${i}`, { warm: true, light: "soft window light" }), score: -4 })),
    ];
    const d = detectDrift({ recent, profile });
    expect(d.moving).toBe(true);
    expect(d.palette!.shift).toBeGreaterThan(0.3);
    expect(d.palette!.direction).toContain("cooler colours");
    expect(d.newSubjects.map((s) => s.term)).toContain("skyline");
    expect(d.rejectedRules).toContainEqual({ dimension: "lighting", rule: "Soft window light", count: 3 });
    expect(d.headline).toMatch(/^Your taste seems to be moving toward cooler colours/);
    // The signature changes when what is said changes.
    const other = detectDrift({ recent: recent.map((r) => ({ ...r, image: { ...r.image, analysis: { ...r.image.analysis, subjects: ["forest"] } } })), profile });
    expect(other.signature).not.toBe(d.signature);
  });
});

describe("conflicting preferences (A21)", () => {
  const locks = { dimensions: [], rules: [], colors: [] };

  it("finds rules against each other and offers to keep either", () => {
    const c = findConflicts({ dimensions: dims({ lighting: ["Soft window light", "Hard direct flash for drama"] }), palette: [], locks, never: [], approved: [] });
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ kind: "rule_vs_rule" });
    expect(c[0]!.resolutions.map((r) => r.action.type)).toEqual(["remove_rule", "remove_rule", "dismiss"]);
    expect(c[0]!.resolutions[0]!.action).toEqual({ type: "remove_rule", dimension: "lighting", text: "Hard direct flash for drama" });
    // A locked rule is never offered for removal.
    const locked = findConflicts({ dimensions: dims({ lighting: ["Soft window light", "Hard direct flash for drama"] }), palette: [], locks: { ...locks, rules: [{ dimension: "lighting", text: "Soft window light" }] }, never: [], approved: [] });
    expect(locked[0]!.resolutions.filter((r) => r.action.type === "remove_rule")).toHaveLength(1);
  });

  it("finds approvals that break a never, with the images as evidence", () => {
    const approved = [img("a1", { warm: false }), img("a2", { warm: false }), img("a3")];
    const c = findConflicts({ dimensions: dims({ lighting: ["Never use hard direct flash"] }), palette: [], locks, never: [], approved });
    const hit = c.find((x) => x.kind === "approval_vs_never")!;
    expect(hit.evidence.map((e) => e.assetId)).toEqual(["a1", "a2"]);
    expect(hit.resolutions.map((r) => r.key)).toEqual(["remove_rule", "exclude", "dismiss"]);
    expect(hit.resolutions[1]!.action).toEqual({ type: "exclude_signals", assetIds: ["a1", "a2"] });
    // One stray approval is not a conflict.
    expect(findConflicts({ dimensions: dims({ lighting: ["Never use hard direct flash"] }), palette: [], locks, never: [], approved: approved.slice(1) }).filter((x) => x.kind === "approval_vs_never")).toEqual([]);
  });

  it("finds a locked colour that recent approvals no longer use", () => {
    const approved = Array.from({ length: 5 }, (_, i) => img(`c${i}`, { warm: false }));
    const c = findConflicts({ dimensions: dims({}), palette: palette(WARM), locks: { ...locks, colors: ["#c9632b"] }, never: [], approved });
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ kind: "lock_vs_approvals" });
    expect(c[0]!.detail).toContain("0 of your last 5");
    expect(c[0]!.resolutions[0]!.action).toEqual({ type: "unlock", target: { type: "color", hex: "#c9632b" } });
    // Followed locks, and too few approvals, are not conflicts.
    expect(findConflicts({ dimensions: dims({}), palette: palette(WARM), locks: { ...locks, colors: ["#c9632b"] }, never: [], approved: Array.from({ length: 5 }, (_, i) => img(`w${i}`)) })).toEqual([]);
    expect(findConflicts({ dimensions: dims({}), palette: palette(WARM), locks: { ...locks, colors: ["#c9632b"] }, never: [], approved: approved.slice(0, 3) })).toEqual([]);
  });

  it("gives the same id to the same contradiction", () => {
    const input = { dimensions: dims({ lighting: ["Soft window light", "Hard direct flash for drama"] }), palette: [], locks, never: [], approved: [] };
    expect(findConflicts(input)[0]!.id).toBe(findConflicts(input)[0]!.id);
  });
});

describe("recommendation ranking (addendum 6)", () => {
  const cand = (i: TasteImage, o: Partial<RankCandidate> = {}): RankCandidate => ({ ...i, signalScore: 0, acted: false, shownCount: 0, lastShownAt: null, ...o });
  const pool = [cand(img("warm1")), cand(img("warm2")), cand(img("cool1", { warm: false })), cand(img("rejected", { warm: true }), { signalScore: -4 }), cand(img("seen", { warm: true }), { shownCount: 3, lastShownAt: new Date(NOW - 86_400_000) })];

  it("combines named components, explains from them, and never recommends a rejected image", () => {
    const r = rankRecommendations(pool, { taste: TASTE, model: null, experimentation: 0, limit: 5, now: NOW });
    expect(r.map((x) => x.id)).not.toContain("rejected");
    expect(r[0]!.id).toBe("warm1");
    expect(r[0]!.components).toMatchObject({ attributes: 0.5, board: null, novelty: 1, exposure: 0, diversity: 0 });
    expect(r[0]!.components.taste).toBeGreaterThan(0.8);
    expect(r[0]!.why).toContain("close to Brand");
    const seen = r.find((x) => x.id === "seen")!;
    expect(seen.components.exposure).toBeGreaterThan(0.8);
    expect(seen.why).toContain("shown recently");
    const cool = r.find((x) => x.id === "cool1")!;
    expect(cool.components.negative).toBeGreaterThan(0); // "glossy chrome" is ruled out by the profile
    expect(cool.why).toContain("rules out");
  });

  it("keeps the list varied, and experimentation brings the unfamiliar forward", () => {
    const safe = rankRecommendations(pool, { taste: TASTE, model: null, experimentation: 0, limit: 3, now: NOW }).map((x) => x.id);
    const bold = rankRecommendations(pool, { taste: { ...TASTE, never: [] }, model: null, experimentation: 1, limit: 3, now: NOW });
    expect(safe.indexOf("cool1")).not.toBe(0);
    expect(bold[0]!.id).toBe("cool1");
    expect(bold[0]!.why).toContain("experimentation");
    // The second warm image pays a diversity penalty for looking like the first.
    const r = rankRecommendations(pool, { taste: TASTE, model: null, experimentation: 0, limit: 5, now: NOW });
    expect(r.find((x) => x.id === "warm2")!.components.diversity).toBeGreaterThan(0.9);
  });

  it("uses the board and the preference model when given", () => {
    const { sets: s, images } = sets("r", false);
    const model = fitPreferenceModel(images, buildComparisons({ sets: s, points: [] }, NOW))!;
    const r = rankRecommendations(pool, { taste: TASTE, model, board: { centroid: vec(0.1, 1), name: "Night" }, experimentation: 0, limit: 5, now: NOW });
    const cool = r.find((x) => x.id === "cool1")!;
    expect(cool.components.board).toBeGreaterThan(0.9);
    expect(cool.components.attributes).toBeGreaterThan(0.5);
    expect(cool.why).toContain("fits the board Night");
  });
});

describe("timeline and version comparison (A17, addendum 4)", () => {
  const v1 = { palette: palette(WARM), dimensions: dims({ lighting: ["Soft window light"] }), style_brief: "One.", negative_brief: "neon", mood: [{ term: "calm" }] };
  const v2 = { palette: palette([WARM[0]!, WARM[1]!, COOL[0]!]), dimensions: dims({ lighting: ["Soft window light", "Keep shadows open"], texture: ["Matte paper"] }), style_brief: "Two.", negative_brief: "neon", mood: [{ term: "calm" }, { term: "quiet" }] };

  it("says what changed in words", () => {
    const d = diffVersions(v1, v2);
    expect(d.coloursAdded).toEqual([COOL[0]]);
    expect(d.coloursRemoved).toEqual([WARM[2]]);
    expect(d.rules.lighting).toEqual({ added: ["Keep shadows open"], removed: [] });
    expect(d.moodAdded).toEqual(["quiet"]);
    expect(d.briefChanged).toBe(true);
    const text = describeChange(d);
    expect(text).toContain("Palette: added #1F4E79 and dropped #F2D9B0");
    expect(text).toContain("lighting (1 added)");
    expect(text).toContain("texture (1 added)");
    expect(describeChange(diffVersions(v1, v1))).toBe("Nothing changed in the rules, colours or brief.");
    expect(describeChange(diffVersions(null, v1), true)).toBe("The first version: 3 colours and 1 rule.");
  });

  it("evaluates a version on held-out comparisons only when there are some", () => {
    const images = new Map([["w", img("w")], ["c", img("c", { warm: false })]]);
    const held = [{ winner: "w", loser: "c", weight: 1, holdout: true, source: "set" as const }];
    expect(evaluateVersion({ palette: palette(WARM), centroid: vec(1, 0.1) }, held, images)).toMatchObject({ pairs: 1, correct: 1 });
    expect(evaluateVersion({ palette: palette(COOL), centroid: vec(0.1, 1) }, held, images)).toMatchObject({ pairs: 1, correct: 0 });
    expect(evaluateVersion({ palette: palette(WARM), centroid: null }, [], images)).toBeNull();
  });
});

describe("translate this taste (A23)", () => {
  const t = { palette: palette(WARM), dimensions: dims({ lighting: ["Soft window light"], texture: ["Matte linen and paper"], typography: ["Set headlines in a high-contrast serif"], composition: ["Leave a third of the frame empty"] }), mood: [{ term: "calm" }] };

  it("re-addresses the profile's own rules to four fields", () => {
    const tr = translateLocal(t);
    expect(tr.fashion.rules.join(" ")).toContain("Fabrics and finishes: matte linen and paper");
    expect(tr.interiors.rules.join(" ")).toContain("#C9632B");
    expect(tr.photography.rules[0]).toBe("Light: soft window light");
    expect(tr.graphic_design.rules[0]).toBe("Type: set headlines in a high-contrast serif");
    for (const k of ["fashion", "interiors", "photography", "graphic_design"] as const) expect(tr[k].rules.length).toBeLessThanOrEqual(6);
  });

  it("is used in a prompt only when the prompt is clearly in one field", () => {
    expect(categoryForPrompt("a linen coat on a hanger, lookbook")).toBe("fashion");
    expect(categoryForPrompt("a calm living room with a low sofa")).toBe("interiors");
    expect(categoryForPrompt("a bottle on a table")).toBeNull();
    expect(categoryForPrompt("a fashion poster")).toBeNull(); // two fields: unclear
    const translations = { ...translateLocal(t), source: "local", profile_version: 3, model: null, built_at: "2026-12-12T00:00:00Z" };
    expect(translationForPrompt("a linen coat, lookbook", translations)).toMatchObject({ category: "fashion", label: "For fashion" });
    expect(translationForPrompt("a bottle on a table", translations)).toBeNull();
    expect(translationForPrompt("a linen coat", { junk: true })).toBeNull();
    const taste = { style_brief: "Warm.", negative_brief: "", palette: [], composition: {}, lighting: {}, reference_asset_ids: [], translations };
    const kit = { brand_name: null, do_list: [], dont_list: [] };
    expect(assemblePrompt({ userPrompt: "a linen coat, lookbook", mode: "generate", taste, kit }).finalPrompt).toContain("For fashion: Build looks around");
    expect(assemblePrompt({ userPrompt: "a bottle on a table", mode: "generate", taste, kit }).finalPrompt).not.toContain("For fashion");
  });
});

describe("profile settings", () => {
  it("reads anything safely and keeps weights within bounds", () => {
    expect(parseSettings(null)).toMatchObject({ weights: {}, experimentation: 0.2, drift: null, dismissed_conflicts: [] });
    expect(parseSettings({ weights: { skip: -9, favourite: 8, nonsense: 3 }, experimentation: 0.7 })).toMatchObject({ weights: { skip: -0.5, favourite: 8 }, experimentation: 0.7 });
    expect(parseSettings({ experimentation: 7 }).experimentation).toBe(0.2); // invalid: defaults
  });
});

describe("conflicts between long, scoped rules", () => {
  it("does not report two long rules that only share one opposite word", () => {
    const rules = [
      "In botanical and celestial work, a near-black ground fills most of the frame",
      "Celestial subjects are cold chrome, with midtones rising to white, and a faint blue cast",
      "Soft diffused window light",
      "Hard direct flash on product",
    ];
    const found = findConflicts({ dimensions: dims({ color: rules }), palette: [], locks: { dimensions: [], rules: [], colors: [] }, never: [], approved: [] }).filter((c) => c.kind === "rule_vs_rule");
    expect(found).toHaveLength(1);
    expect(found[0]!.evidence.map((e) => e.text)).toEqual(["Soft diffused window light", "Hard direct flash on product"]);
  });
});
