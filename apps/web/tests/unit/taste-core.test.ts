/** Taste core: the pure logic (signal weights, accuracy, locks, dimensions, board exclusion). No database. */
import { describe, expect, it } from "vitest";
import type { TastePaletteEntry } from "@atelier/shared";
import { SIGNAL_KINDS, parseLocks, regionBoxSchema, type TasteDimensions, type TasteLocks } from "@/lib/taste/model";
import { PASSIVE_CAP, PASSIVE_FLOOR, SIGNAL_WEIGHTS, WEIGHT_BOUNDS, resolveWeights, accuracySummary, scoreSignals, signalBoost, wilsonInterval, MIN_RESOLVED_PREDICTIONS } from "@/lib/taste/weights";
import { applyLocks, isRuleLocked, lockedItems, lockedRuleTexts, pruneLocks, setLock } from "@/lib/taste/locks";
import { classifyFont, deriveDimensions, dimensionsOf, editRule, pickDimensionExamples, RuleEditError, rulesForPrompt, withRegionCounts } from "@/lib/taste/dimensions";
import { aggregatePalette, assetWeight, type TasteSourceAsset } from "@/lib/taste/aggregate";
import { assemblePrompt } from "@/lib/taste/prompt";
import { grammarText } from "@/lib/taste/harness";
import { isExcludedByBoards } from "@/lib/taste/rebuild";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 12, minute)).toISOString();

describe("signal weights (A7)", () => {
  it("has a weight for every kind in the ledger, matching the founder's table", () => {
    for (const k of SIGNAL_KINDS) expect(SIGNAL_WEIGHTS[k]).toBeTruthy();
    const points = Object.fromEntries(SIGNAL_KINDS.map((k) => [k, SIGNAL_WEIGHTS[k].weight]));
    expect(points).toMatchObject({
      favourite: 5, approve: 5, export: 4, save: 3, duel_win: 3, quiz_pick: 3, edit_accept: 3, region_like: 3,
      engage: 0.5, view: 0, skip: -0.1, reject: -4, dislike: -5,
    });
    expect(SIGNAL_WEIGHTS.favourite.intent).toBe("intentional");
    expect(SIGNAL_WEIGHTS.export.intent).toBe("passive");
    expect(SIGNAL_WEIGHTS.skip.intent).toBe("passive");
  });

  it("intentional feedback outweighs passive behaviour", () => {
    const passive = Object.values(SIGNAL_WEIGHTS).filter((w) => w.intent === "passive");
    expect(Math.max(...passive.map((w) => w.weight))).toBeLessThan(SIGNAL_WEIGHTS.approve.weight);
    expect(PASSIVE_CAP).toBeLessThanOrEqual(Math.abs(SIGNAL_WEIGHTS.reject.weight));
  });

  it("caps passive signals per image", () => {
    const s = scoreSignals([{ kind: "save" }, { kind: "export" }, { kind: "export" }, { kind: "export" }, { kind: "edit_accept" }]);
    expect(s.passive).toBe(PASSIVE_CAP);
    expect(s.score).toBe(PASSIVE_CAP);
  });

  it("passive signals never outweigh an explicit rejection, however many there are", () => {
    const many = Array.from({ length: 50 }, () => ({ kind: "export" as const }));
    const s = scoreSignals([{ kind: "reject", user_id: "a", created_at: at(0) }, { kind: "save" }, ...many]);
    expect(s.rejected).toBe(true);
    expect(s.score).toBe(-4);
    // Even when someone else approved it, behaviour adds nothing while a rejection stands.
    const tied = scoreSignals([{ kind: "reject", user_id: "a" }, { kind: "approve", user_id: "b" }, ...many]);
    expect(tied.score).toBe(1);
  });

  it("a passive skip never becomes a dislike, however often it happens or however it is configured", () => {
    const skips = Array.from({ length: 500 }, () => ({ kind: "skip" as const }));
    const alone = scoreSignals(skips);
    expect(alone.score).toBe(0);
    expect(alone.rejected).toBe(false);
    expect(alone.passive).toBe(PASSIVE_FLOOR);
    expect(PASSIVE_FLOOR).toBeGreaterThan(SIGNAL_WEIGHTS.reject.weight);
    // Skips take a little off a saved image but cannot turn it into a counter-example.
    expect(scoreSignals([{ kind: "save" }, ...skips]).score).toBe(2);
    expect(scoreSignals([{ kind: "save" }, { kind: "skip" }]).score).toBe(2.9);
    // A workspace cannot configure a skip into a strong negative, nor a rejection into a positive.
    const w = resolveWeights({ skip: -50, reject: 3, view: 9, favourite: 7 });
    expect(w.skip).toBe(WEIGHT_BOUNDS.skip[0]);
    expect(w.skip).toBeGreaterThanOrEqual(-0.5);
    expect(w.reject).toBeLessThan(0);
    expect(w.view).toBe(0.5);
    expect(w.favourite).toBe(7);
    expect(scoreSignals(skips, { skip: -50 }).score).toBe(0);
    expect(scoreSignals([{ kind: "view" }, { kind: "view" }]).score).toBe(0);
  });

  it("uses a workspace's own weights when given, and ignores excluded signals", () => {
    expect(scoreSignals([{ kind: "favourite", user_id: "a" }], { favourite: 8 }).score).toBe(8);
    expect(scoreSignals([{ kind: "dislike", user_id: "a" }]).score).toBe(-5);
    expect(scoreSignals([{ kind: "dislike", user_id: "a" }]).rejected).toBe(true);
    const s = scoreSignals([{ kind: "reject", user_id: "a", excluded: true }, { kind: "save" }]);
    expect(s.rejected).toBe(false);
    expect(s.score).toBe(3);
    expect(s.count).toBe(1);
  });

  it("only a person's latest rating counts, so a rating can be changed", () => {
    const changedMind = scoreSignals([
      { kind: "reject", user_id: "a", created_at: at(0) },
      { kind: "favourite", user_id: "a", created_at: at(5) },
    ]);
    expect(changedMind.rejected).toBe(false);
    expect(changedMind.score).toBe(5);
    // Order of the list does not matter, the timestamps do.
    const reversed = scoreSignals([
      { kind: "favourite", user_id: "a", created_at: at(5) },
      { kind: "reject", user_id: "a", created_at: at(0) },
    ]);
    expect(reversed.score).toBe(5);
    // Two people: both count.
    expect(scoreSignals([{ kind: "approve", user_id: "a" }, { kind: "favourite", user_id: "b" }]).score).toBe(10);
  });

  it("adds intentional and capped passive together when nobody rejected", () => {
    const s = scoreSignals([{ kind: "approve", user_id: "a" }, { kind: "save" }, { kind: "export" }]);
    expect(s.intentional).toBe(5);
    expect(s.passive).toBe(4);
    expect(s.score).toBe(9);
  });

  it("disliking a part does not reject the whole image; liking a part counts for it", () => {
    expect(scoreSignals([{ kind: "region_dislike", user_id: "a" }]).score).toBe(0);
    expect(scoreSignals([{ kind: "region_like", user_id: "a" }]).score).toBe(3);
  });

  it("turns scores into rebuild weights", () => {
    expect(signalBoost(0, true)).toBe(0); // an unrated draft teaches nothing
    expect(signalBoost(5, true)).toBe(1); // approved
    expect(signalBoost(10, true)).toBe(2); // approved by two people
    expect(signalBoost(4, true)).toBe(0.8); // exported only
    expect(signalBoost(0, false)).toBe(1); // a library image with no signals
    expect(signalBoost(3, false)).toBe(1); // the save itself adds nothing
    expect(signalBoost(8, false)).toBeCloseTo(1.3125); // saved and favourited
    expect(signalBoost(99, false)).toBe(1.5);
    const fav: TasteSourceAsset = { id: "a", weightClass: "inspiration", boost: 1.375, palette: null, embedding: null, analysis: null };
    expect(assetWeight(fav)).toBeCloseTo(1.375);
    expect(assetWeight({ weightClass: "brand" })).toBe(2);
  });

  it("a boosted image pulls the palette toward itself", () => {
    const img = (id: string, hex: string, boost: number): TasteSourceAsset => ({ id, weightClass: "inspiration", boost, palette: [{ hex, proportion: 1 }], embedding: null, analysis: null });
    const kit = { brand_name: null, industry: null, colors: [], fonts: [], do_list: [], dont_list: [] };
    const even = aggregatePalette([img("a", "#c0392b", 1), img("b", "#1f3a93", 1)], kit);
    const boosted = aggregatePalette([img("a", "#c0392b", 1.5), img("b", "#1f3a93", 1)], kit);
    const weight = (p: TastePaletteEntry[], hex: string) => p.find((x) => x.hex === hex)?.weight ?? 0;
    expect(weight(even, "#c0392b")).toBeCloseTo(0.5);
    expect(weight(boosted, "#c0392b")).toBeCloseTo(0.6);
  });
});

describe("prediction accuracy (A8)", () => {
  it("computes the Wilson interval", () => {
    const i = wilsonInterval(8, 10);
    expect(i.low).toBeCloseTo(0.4902, 3);
    expect(i.high).toBeCloseTo(0.9433, 3);
    expect(wilsonInterval(0, 0)).toEqual({ low: 0, high: 1 });
    const all = wilsonInterval(20, 20);
    expect(all.high).toBe(1);
    expect(all.low).toBeCloseTo(0.8389, 3);
    const none = wilsonInterval(0, 20);
    expect(none.low).toBe(0);
  });

  it("shows no percentage below the threshold", () => {
    const s = accuracySummary({ resolved: MIN_RESOLVED_PREDICTIONS - 1, correct: 9 });
    expect(s.enough).toBe(false);
    expect(s.rate).toBeNull();
    expect(s.margin).toBeNull();
    expect(s.sentence).toBe("Not enough picks yet (9)");
    expect(accuracySummary({ resolved: 0, correct: 0 }).sentence).toBe("Not enough picks yet (0)");
  });

  it("states N of M with the margin once there is enough", () => {
    const s = accuracySummary({ resolved: 20, correct: 13, pending: 2, chance: 0.25 });
    expect(s.enough).toBe(true);
    expect(s.rate).toBeCloseTo(0.65);
    expect(s.margin).toBe(19);
    expect(s.sentence).toBe("Predicted your pick 13 of 20 times (65%, plus or minus 19)");
    expect(s.pending).toBe(2);
    expect(s.chance).toBe(0.25);
    // More picks, tighter margin.
    expect(accuracySummary({ resolved: 200, correct: 130 }).margin!).toBeLessThan(s.margin!);
  });
});

const dims = (over: Partial<Record<"color" | "lighting" | "composition" | "typography" | "texture" | "emotion", string[]>> = {}): TasteDimensions => ({
  color: { summary: "c", rules: over.color ?? ["Lead with deep green"] },
  lighting: { summary: "l", rules: over.lighting ?? ["One hard key from the left", "Shadows fall to black"] },
  composition: { summary: "k", rules: over.composition ?? ["One hero, centred"] },
  typography: { summary: "t", rules: over.typography ?? [] },
  texture: { summary: "x", rules: over.texture ?? ["Matte paper"] },
  emotion: { summary: "e", rules: over.emotion ?? ["Should feel hushed"] },
  source: "local",
});
const palette = (...hexes: string[]): TastePaletteEntry[] => hexes.map((hex, i) => ({ hex, role: i === 0 ? "primary" : "secondary", weight: 0.5 / (i + 1) }));

describe("locks (A12)", () => {
  it("adds, removes and lists locks", () => {
    let locks: TasteLocks = parseLocks(null);
    locks = setLock(locks, { type: "rule", dimension: "lighting", text: " One hard key from the left " }, true);
    locks = setLock(locks, { type: "dimension", dimension: "composition" }, true);
    locks = setLock(locks, { type: "color", hex: "#AABBCC" }, true);
    expect(locks).toEqual({ dimensions: ["composition"], rules: [{ dimension: "lighting", text: "One hard key from the left" }], colors: ["#aabbcc"] });
    expect(isRuleLocked(locks, "lighting", "One hard key from the left")).toBe(true);
    expect(isRuleLocked(locks, "lighting", "Shadows fall to black")).toBe(false);
    expect(isRuleLocked(locks, "composition", "anything in a locked dimension")).toBe(true);
    expect(lockedItems(locks).map((l) => l.type)).toEqual(["dimension", "rule", "color"]);
    locks = setLock(locks, { type: "rule", dimension: "lighting", text: "One hard key from the left" }, false);
    expect(locks.rules).toEqual([]);
    // Setting the same lock twice does not duplicate it.
    expect(setLock(setLock(locks, { type: "color", hex: "#aabbcc" }, true), { type: "color", hex: "#AABBCC" }, true).colors).toEqual(["#aabbcc"]);
  });

  it("reads malformed stored locks as no locks", () => {
    expect(parseLocks({ dimensions: ["nonsense"] })).toEqual({ dimensions: [], rules: [], colors: [] });
    expect(parseLocks("x")).toEqual({ dimensions: [], rules: [], colors: [] });
  });

  it("a rebuild cannot change a locked rule, dimension or colour", () => {
    const previous = { dimensions: dims(), palette: palette("#0b3d2e", "#d4af37", "#f5f1e8") };
    const locks: TasteLocks = {
      dimensions: ["composition"],
      rules: [{ dimension: "lighting", text: "Shadows fall to black" }],
      colors: ["#d4af37"],
    };
    // The rebuild came back with everything different.
    const rebuilt = {
      dimensions: dims({ lighting: ["Soft daylight from a window"], composition: ["Busy flat lay", "Crop tight"], color: ["Lead with pink"] }),
      palette: palette("#ff69b4", "#ffffff"),
    };
    const out = applyLocks(previous, rebuilt, locks);
    expect(out.dimensions.lighting.rules).toContain("Shadows fall to black"); // word for word
    expect(out.dimensions.lighting.rules).toContain("Soft daylight from a window"); // the new learning is kept beside it
    expect(out.dimensions.composition).toEqual(previous.dimensions.composition); // the whole dimension, summary included
    expect(out.palette.find((p) => p.hex === "#d4af37")).toEqual(previous.palette[1]); // same role and weight
    expect(out.dimensions.color.rules).toEqual(["Lead with pink"]); // unlocked things do change
    expect(out.palette.map((p) => p.hex)).toEqual(["#ff69b4", "#ffffff", "#d4af37"]);
    // Inputs are not mutated.
    expect(rebuilt.dimensions.lighting.rules).toEqual(["Soft daylight from a window"]);
    expect(rebuilt.palette).toHaveLength(2);
  });

  it("keeps a locked rule in its old position and does not duplicate it", () => {
    const previous = { dimensions: dims({ lighting: ["A", "Keep me exactly", "C"] }), palette: [] };
    const locks: TasteLocks = { dimensions: [], rules: [{ dimension: "lighting", text: "Keep me exactly" }], colors: [] };
    const moved = applyLocks(previous, { dimensions: dims({ lighting: ["X", "Y", "Z"] }), palette: [] }, locks);
    expect(moved.dimensions.lighting.rules).toEqual(["X", "Keep me exactly", "Y", "Z"]);
    const already = applyLocks(previous, { dimensions: dims({ lighting: ["X", "Keep me exactly"] }), palette: [] }, locks);
    expect(already.dimensions.lighting.rules).toEqual(["X", "Keep me exactly"]);
  });

  it("locked items survive when the dimension or palette is full; unlocked ones give way", () => {
    const ten = Array.from({ length: 10 }, (_, i) => `New rule number ${i}`);
    const locks: TasteLocks = { dimensions: [], rules: [{ dimension: "texture", text: "Matte paper" }], colors: ["#111111"] };
    const out = applyLocks({ dimensions: dims(), palette: palette("#111111") }, { dimensions: dims({ texture: ten }), palette: palette(...Array.from({ length: 10 }, (_, i) => `#0000${(i + 10).toString(16)}0`)) }, locks);
    expect(out.dimensions.texture.rules).toHaveLength(10);
    expect(out.dimensions.texture.rules).toContain("Matte paper");
    expect(out.palette).toHaveLength(10);
    expect(out.palette.some((p) => p.hex === "#111111")).toBe(true);
  });

  it("a rule lock holds even with no previous version; lists what Claude is told is fixed", () => {
    const locks: TasteLocks = { dimensions: ["emotion"], rules: [{ dimension: "color", text: "Never use pure white" }], colors: [] };
    const out = applyLocks(null, { dimensions: dims(), palette: [] }, locks);
    expect(out.dimensions.color.rules[0]).toBe("Never use pure white");
    expect(lockedRuleTexts(locks, dims())).toEqual(["Should feel hushed", "Never use pure white"]);
  });

  it("prunes locks that point at nothing", () => {
    const locks: TasteLocks = { dimensions: ["lighting"], rules: [{ dimension: "color", text: "Gone" }, { dimension: "color", text: "Lead with deep green" }], colors: ["#000000", "#0b3d2e"] };
    expect(pruneLocks(locks, { dimensions: dims(), palette: palette("#0b3d2e") })).toEqual({
      dimensions: ["lighting"], rules: [{ dimension: "color", text: "Lead with deep green" }], colors: ["#0b3d2e"],
    });
  });
});

describe("dimensions (A4, A9)", () => {
  const grammar = {
    essence: "Old pictures in new materials: museum light on black.",
    style_brief: "x ".repeat(120).trim(),
    negative_brief: "neon",
    palette_usage: "Near-black ground carries every frame. Gold for the hero only; lapis as the single accent.",
    lighting_rules: ["One hard key from the upper left"],
    composition_rules: ["One hero, centred", "Generous dark negative space"],
    materials: ["gold leaf", "holographic foil"],
    motifs: [],
    signature_moves: ["Black is a material"],
    never: ["daylight"],
    mood: ["gilded", "hushed", "devotional"],
    gaps: [],
    confidence: "medium" as const,
  };

  it("derives all six from a grammar and the brand kit", () => {
    const d = deriveDimensions({
      grammar, palette: palette("#0a0a0c", "#916c3e"), compositionRules: [], lightingRules: [], mood: [],
      fonts: [{ family: "Canela", role: "headline" }, { family: "Inter", role: "body" }], typographyObserved: ["small caps along the bottom edge"],
    });
    expect(d.source).toBe("local");
    expect(d.color.rules).toEqual(["Near-black ground carries every frame", "Gold for the hero only", "lapis as the single accent"]);
    expect(d.lighting.rules).toEqual(["One hard key from the upper left"]);
    expect(d.composition.rules).toHaveLength(2);
    expect(d.texture.rules).toEqual(["gold leaf", "holographic foil"]);
    expect(d.emotion.rules).toEqual(["Should feel gilded, hushed and devotional"]);
    expect(d.emotion.summary).toBe(grammar.essence);
    expect(d.typography.rules).toEqual(["Set headline text in Canela", "Set body text in Inter", "Lettering seen in the images: small caps along the bottom edge"]);
    expect(d.typography.detail).toMatchObject({ classification: "serif and sans serif", pairing: "Canela with Inter", placement: "small caps along the bottom edge", weight: null });
  });

  it("derives a basic version without a grammar and leaves empty what it cannot support", () => {
    const d = deriveDimensions({
      grammar: null, palette: [{ hex: "#112233", role: "primary", weight: 0.6 }, { hex: "#ffcc00", role: "accent", weight: 0.1 }],
      compositionRules: ["Centre the subject"], lightingRules: [], lightingObserved: [{ term: "soft window light" }], mood: [{ term: "calm" }, { term: "warm" }],
      fonts: [], typographyObserved: [], styleKeywords: ["minimal", "film grain", "linen backdrop"],
    });
    expect(d.color.rules).toEqual(["Lead with #112233", "Use #FFCC00 as the accent, sparingly"]);
    expect(d.lighting.rules).toEqual([]);
    expect(d.lighting.summary).toBe("Most often seen: soft window light.");
    expect(d.texture.rules).toEqual(["Recurring finish: film grain", "Recurring finish: linen backdrop"]);
    expect(d.emotion.rules).toEqual(["Should feel calm and warm"]);
    expect(d.typography.rules).toEqual([]);
    expect(d.typography.detail?.classification).toBeNull();
  });

  it("classifies fonts by name, or not at all", () => {
    expect(classifyFont("Playfair Display")).toBe("serif");
    expect(classifyFont("DM Sans")).toBe("sans serif");
    expect(classifyFont("IBM Plex Mono")).toBe("monospace");
    expect(classifyFont("Zxqv")).toBeNull();
  });

  it("uses stored dimensions when a version has them, else derives", () => {
    const base = { grammar: null, palette: [], composition: { rules: ["A rule here"] }, lighting: {}, mood: [], typography: {} };
    expect(dimensionsOf({ ...base, dimensions: dims() }).lighting.rules).toHaveLength(2);
    expect(dimensionsOf({ ...base, dimensions: null }).composition.rules).toEqual(["A rule here"]);
  });

  it("adds, edits and removes a rule without touching the input", () => {
    const d = dims();
    const added = editRule(d, { op: "add", dimension: "typography", text: "  Headlines in small caps  " });
    expect(added.dimensions.typography.rules).toEqual(["Headlines in small caps"]);
    expect(added.note).toBe("Added a typography rule");
    const edited = editRule(d, { op: "edit", dimension: "lighting", index: 1, text: "Shadows stay open" });
    expect(edited.dimensions.lighting.rules).toEqual(["One hard key from the left", "Shadows stay open"]);
    expect(edited.before).toBe("Shadows fall to black");
    const removed = editRule(d, { op: "remove", dimension: "lighting", index: 0 });
    expect(removed.dimensions.lighting.rules).toEqual(["Shadows fall to black"]);
    expect(removed.note).toBe("Removed a lighting rule");
    expect(editRule(d, { op: "add", dimension: "color", text: "Use gold sparingly" }).note).toBe("Added a colour rule");
    expect(d.lighting.rules).toHaveLength(2);
    expect(d.typography.rules).toEqual([]);
  });

  it("refuses bad edits with a message for people", () => {
    const d = dims({ color: Array.from({ length: 10 }, (_, i) => `Colour rule ${i}`) });
    expect(() => editRule(d, { op: "add", dimension: "color", text: "One more" })).toThrow(/at most 10/);
    expect(() => editRule(d, { op: "add", dimension: "lighting", text: "x" })).toThrow(RuleEditError);
    expect(() => editRule(d, { op: "add", dimension: "lighting", text: "one hard key from the LEFT" })).toThrow(/already there/);
    expect(() => editRule(d, { op: "edit", dimension: "lighting", index: 7, text: "Something else" })).toThrow(/no longer exists/);
    expect(() => editRule(d, { op: "remove", dimension: "lighting", index: -1 })).toThrow(RuleEditError);
    expect(() => editRule(d, { op: "add", dimension: "lighting", text: "x".repeat(300) })).toThrow(/under 240/);
  });

  it("notes marked regions in the local fallback", () => {
    const d = withRegionCounts(dims(), [
      { kind: "region_like", dimensions: ["lighting", "color"] },
      { kind: "region_like", dimensions: ["lighting"] },
      { kind: "region_dislike", dimensions: ["lighting"] },
    ]);
    expect(d.lighting.summary).toBe("l Marked on images: 2 liked details, 1 disliked detail.");
    expect(d.color.summary).toBe("c Marked on images: 1 liked detail.");
    expect(d.texture.summary).toBe("x");
  });

  it("picks example images per dimension, liked regions first, spread across dimensions", () => {
    const taste = {
      dimensions: dims({ lighting: ["One hard key light from the left"], composition: ["One hero, centred, generous negative space"], typography: ["Small caps"], emotion: ["Should feel hushed"] }),
      palette: [{ hex: "#0b3d2e" }],
    };
    const c = (id: string, hex: string, a: Partial<NonNullable<Parameters<typeof pickDimensionExamples>[0][number]["analysis"]>>, liked?: ("lighting" | "color")[]) =>
      ({ id, palette: [{ hex, proportion: 1 }], analysis: a, liked });
    const picked = pickDimensionExamples([
      c("green", "#0b3d2e", { lighting: "soft overcast", composition: "flat lay", mood: ["busy"] }),
      c("hard", "#888888", { lighting: "hard key light, deep shadow", composition: "diagonal", mood: ["tense"] }),
      c("hero", "#777777", { lighting: "even", composition: "single centred hero with negative space", mood: ["hushed"] }),
      c("type", "#666666", { typography_observed: "small caps wordmark", mood: ["loud"] }),
      c("none", "#555555", { typography_observed: "None visible" }),
      c("liked", "#ff00ff", { lighting: "flat", mood: ["odd"] }, ["lighting"]),
    ], taste, 2);
    expect(picked.color[0]).toBe("green");
    expect(picked.lighting[0]).toBe("liked"); // a liked region beats word overlap
    expect(picked.lighting[1]).toBe("hard");
    expect(picked.composition[0]).toBe("hero");
    expect(picked.typography).toEqual(["type"]); // "None visible" is not lettering
    expect(picked.emotion[0]).toBe("hero");
    expect(picked.texture).toEqual([]);
    for (const list of Object.values(picked)) expect(list.length).toBeLessThanOrEqual(2);
  });

  it("feeds dimension rules into the prompt and the harness text", () => {
    const d = dims({ typography: ["Small caps only"] });
    expect(rulesForPrompt(d)).toEqual({ color: ["Lead with deep green"], typography: ["Small caps only"], texture: ["Matte paper"], emotion: ["Should feel hushed"] });
    const base = { style_brief: "Brief.", negative_brief: "", palette: [], composition: { rules: ["One hero, centred"] }, lighting: { rules: [] }, reference_asset_ids: [] };
    const without = assemblePrompt({ userPrompt: "a bottle", mode: "generate", taste: base, kit: { brand_name: null, do_list: [], dont_list: [] } });
    const withDims = assemblePrompt({ userPrompt: "a bottle", mode: "generate", taste: { ...base, dimensions: d }, kit: { brand_name: null, do_list: [], dont_list: [] } });
    expect(without.finalPrompt).not.toContain("Materials and finish");
    expect(withDims.finalPrompt).toContain("Colour: Lead with deep green.");
    expect(withDims.finalPrompt).toContain("Materials and finish: Matte paper.");
    expect(withDims.finalPrompt).toContain("Feeling: Should feel hushed.");
    expect(withDims.finalPrompt).toContain("Typography: If any text appears: Small caps only.");
    // With a grammar, edited dimension rules replace the grammar's own light and composition lines.
    const text = grammarText({ style_brief: "Brief.", grammar, dimensions: dims({ lighting: ["Edited light rule"] }), palette: [] });
    expect(text).toContain("Light: Edited light rule");
    expect(text).not.toContain("One hard key from the upper left");
    expect(text).toContain("Materials and finish: Matte paper");
    expect(text).toContain("Emotion: Should feel hushed");
  });
});

describe("regions and board exclusion (A6, A13)", () => {
  it("validates a region box", () => {
    expect(regionBoxSchema.safeParse({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }).success).toBe(true);
    expect(regionBoxSchema.safeParse({ x: 0.9, y: 0.2, w: 0.3, h: 0.4 }).success).toBe(false); // runs off the image
    expect(regionBoxSchema.safeParse({ x: 0.1, y: 0.2, w: 0.001, h: 0.4 }).success).toBe(false); // too small
    expect(regionBoxSchema.safeParse({ x: -0.1, y: 0, w: 0.5, h: 0.5 }).success).toBe(false);
  });

  it("leaves out images whose only boards are excluded, except the brand's own work", () => {
    expect(isExcludedByBoards({ onBoard: true, onIncludedBoard: false, brandWork: false })).toBe(true);
    expect(isExcludedByBoards({ onBoard: true, onIncludedBoard: true, brandWork: false })).toBe(false); // also on an included board
    expect(isExcludedByBoards({ onBoard: false, onIncludedBoard: false, brandWork: false })).toBe(false); // on no board at all
    expect(isExcludedByBoards({ onBoard: true, onIncludedBoard: false, brandWork: true })).toBe(false); // brand-owned work always counts
  });
});
