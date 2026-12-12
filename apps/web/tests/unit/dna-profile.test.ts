/** Taste DNA results: name, description, palette, type, bars, moodboard, compatibility, seed, recap arithmetic. Pure logic. */
import { describe, expect, it } from "vitest";
import { AXIS_INFO, rng, zeroVector, type AxisVector } from "@/lib/dna/axes";
import { nextQuestion, type Answered } from "@/lib/dna/adaptive";
import {
  TYPE_PAIRINGS, axisScores, scoresFromValues, buildPalette, compatibility, describeHex, localDescription, localName, moodboard, personalityBars, tellingPair, typePairing,
} from "@/lib/dna/profile";
import { QUIZ_IMAGES } from "@/lib/dna/quiz-set";
import { computeResult } from "@/lib/dna/result";
import { seedFromResult } from "@/lib/dna/seed";
import { tasteDimensionsSchema } from "@/lib/taste/model";
import { tastePaletteEntrySchema } from "@atelier/shared";
import { enoughActivity, isShareable, parsePeriod, profileShift, topColours, MIN_RECAP_EVENTS } from "@/lib/dna/recap-logic";
import { MAKE_KINDS, MAKE_SPECS, MAKE_DRAFTS } from "@/lib/dna/make-kinds";
import { CARD_FORMATS } from "@/lib/dna/card-formats";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Scores for a synthetic profile. */
const belief = (values: Partial<AxisVector>) => values;
const fromValues = scoresFromValues;
const words = (s: string) => s.trim().split(/\s+/).length;

function randomHistory(seed: number): Answered[] {
  const r = rng(seed);
  const h: Answered[] = [];
  for (;;) {
    const q = nextQuestion(QUIZ_IMAGES, h, seed);
    if (!q) break;
    const x = r();
    h.push({ left: q.left, right: q.right, strategy: q.strategy, holdout: q.holdout, predicted: q.predicted, choice: x < 0.42 ? "left" : x < 0.84 ? "right" : x < 0.92 ? "skip" : "neither" });
  }
  return h;
}

describe("bars (B5)", () => {
  const img = (id: string, ornament: number) => ({ ...QUIZ_IMAGES[0]!, id, axes: { ...zeroVector(), ornament } });
  const images = new Map([img("plain", -0.8), img("rich", 0.8), img("mid", 0)].map((i) => [i.id, i]));
  const pick = (left: string, right: string, choice: Answered["choice"], holdout = false): Answered => ({ left, right, choice, holdout, strategy: "isolate", predicted: "left" });

  it("tallies the picks per axis and says how many pairs are behind each reading", () => {
    const five = [pick("plain", "rich", "left"), pick("rich", "plain", "right"), pick("plain", "rich", "left"), pick("rich", "plain", "right"), pick("plain", "rich", "left")];
    const scores = axisScores(images, five);
    const o = scores.find((s) => s.axis === "ornament")!;
    expect(o).toMatchObject({ lean: "clear", pairs: 5, toward: 5 });
    expect(o.value).toBeLessThan(0);
    const bar = personalityBars(scores).find((b) => b.axis === "ornament")!;
    expect(bar.step).toBe(0);
    expect(bar.reading).toBe("A clear lean: you kept bare surfaces and a lot of empty space, in 5 of 5 pairs that differed on this.");
    // One pick the other way makes it a slight lean, and the reading says so.
    const mixed = personalityBars(axisScores(images, [...five, pick("plain", "rich", "right")])).find((b) => b.axis === "ornament")!;
    expect(mixed).toMatchObject({ step: 1, lean: "slight", reading: "A slight lean towards bare surfaces and a lot of empty space (5 of 6 pairs)." });
    const untested = personalityBars(scores).find((b) => b.axis === "warmth")!;
    expect(untested).toMatchObject({ step: 2, lean: "balanced", reading: "Too few of your pairs differed on this to say." });
  });

  it("one or two answers are not a lean, and held-out pairs, skips and 'neither' do not count", () => {
    const two = axisScores(images, [pick("plain", "rich", "left"), pick("plain", "rich", "left")]);
    expect(two.find((s) => s.axis === "ornament")!.lean).toBe("balanced");
    expect(personalityBars(two).find((b) => b.axis === "ornament")!.reading).toBe("Only 2 of your pairs differed on this: too few to call a lean.");
    const noise = [pick("plain", "rich", "left", true), pick("plain", "rich", "skip"), pick("plain", "rich", "neither"), pick("plain", "rich", null)];
    expect(axisScores(images, noise).find((s) => s.axis === "ornament")).toMatchObject({ value: 0, pairs: 0, lean: "balanced" });
    const split = axisScores(images, [pick("plain", "rich", "left"), pick("plain", "rich", "right"), pick("plain", "rich", "left"), pick("plain", "rich", "right")]);
    expect(personalityBars(split).find((b) => b.axis === "ornament")!.reading).toBe("No lean either way: 2 of 4 pairs went to the ornate side.");
  });

  it("places a lean on five steps and never shows decimals or percentages", () => {
    const bars = personalityBars(fromValues({ warmth: 0.9, ornament: -0.5, form: 0.05, era: -0.9 }));
    const by = Object.fromEntries(bars.map((b) => [b.axis, b]));
    expect([by.warmth!.step, by.ornament!.step, by.form!.step, by.era!.step]).toEqual([4, 1, 2, 0]);
    for (const b of bars) expect(b.reading).not.toMatch(/\d\.\d|%/);
  });
});

describe("name and description (B2, B7)", () => {
  it("names are two or three visual words for any set of answers", () => {
    for (let seed = 1; seed <= 80; seed++) {
      const r = computeResult(randomHistory(seed), seed);
      expect(words(r.name), r.name).toBeGreaterThanOrEqual(2);
      expect(words(r.name), r.name).toBeLessThanOrEqual(3);
      expect(r.name).not.toMatch(/dreamer|soul|rebel|romantic|spirit|introvert|extrovert|personality/i);
    }
  });

  it("names come from the strongest leans", () => {
    const scores = fromValues(belief({ era: 0.9, ornament: -0.7 }));
    const name = localName(scores, 1);
    const pool = [...AXIS_INFO.era.high.adjectives, ...AXIS_INFO.era.high.nouns, ...AXIS_INFO.ornament.low.adjectives, ...AXIS_INFO.ornament.low.nouns];
    for (const w of name.split(" ")) expect(pool).toContain(w);
    expect(localName(fromValues(belief({})), 1)).toBe("Open Field");
  });

  it("descriptions are 60 to 90 words, in the second person, for any set of answers", () => {
    for (let seed = 1; seed <= 80; seed++) {
      const r = computeResult(randomHistory(seed), seed);
      expect(words(r.description), `${seed}: ${r.description}`).toBeGreaterThanOrEqual(60);
      expect(words(r.description), `${seed}: ${r.description}`).toBeLessThanOrEqual(90);
      expect(r.description).toMatch(/\byou(r)?\b/i);
      expect(r.source).toBe("local");
    }
  });

  it("says so when the choices show no lean, instead of inventing one", () => {
    const d = localDescription({ scores: fromValues(belief({})), palette: [], picked: [], answered: 0 });
    expect(d).toMatch(/did not settle on one direction/);
    expect(words(d)).toBeGreaterThanOrEqual(60);
  });
});

describe("palette (B3)", () => {
  it("merges the picked images' palettes into 5 to 6 colours with roles", () => {
    for (let seed = 1; seed <= 30; seed++) {
      const r = computeResult(randomHistory(seed), seed);
      expect(r.palette.length).toBeGreaterThanOrEqual(5);
      expect(r.palette.length).toBeLessThanOrEqual(6);
      expect(new Set(r.palette.map((p) => p.role)).size).toBe(r.palette.length);
      expect(new Set(r.palette.map((p) => p.hex)).size).toBe(r.palette.length);
      expect(r.palette[0]!.role).toBe("Ground");
      for (const p of r.palette) expect(p.hex).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("weights colours by how much of the pictures they cover and merges near-identical ones", () => {
    const p = buildPalette([
      { palette: [{ hex: "#101010", proportion: 0.7 }, { hex: "#e03020", proportion: 0.3 }] },
      { palette: [{ hex: "#121212", proportion: 0.6 }, { hex: "#f0f0e8", proportion: 0.4 }] },
    ]);
    expect(p).toHaveLength(3);
    expect(p.find((c) => c.role === "Ground")!.hex).toBe("#101010");
    expect(p.find((c) => c.role === "Accent")!.hex).toBe("#e03020");
    expect(buildPalette([])).toEqual([]);
  });

  it("names colours plainly", () => {
    expect(describeHex("#0a0a0a")).toBe("near-black");
    expect(describeHex("#f4f4f4")).toBe("off-white");
    expect(describeHex("#b85033")).toMatch(/terracotta|rose/);
    expect(describeHex("#3355aa")).toMatch(/blue/);
  });
});

describe("type pairing (B4)", () => {
  it("maps profiles to different pairings and every font file exists", () => {
    const pick = (m: Partial<AxisVector>) => typePairing(fromValues(belief(m))).id;
    expect(pick({ era: 0.9, form: 0.6 })).toBe("space-grotesk-inter");
    expect(pick({ era: -0.9, light: -0.6 })).toBe("cormorant-inter");
    expect(pick({ energy: 0.9, chroma: 0.9 })).toBe("syne-work");
    expect(pick({ ornament: -0.9, energy: -0.9 })).toBe("instrument-inter");
    expect(pick({})).toBe("instrument-inter");
    for (const p of TYPE_PAIRINGS) {
      for (const f of [p.headline, p.body]) expect(existsSync(join(process.cwd(), "public", "quiz", "fonts", f.file)), f.file).toBe(true);
      expect(p.why.length).toBeGreaterThan(30);
    }
  });
});

describe("moodboard (B6)", () => {
  it("is 6 to 9 images that fit the profile, without rejected ones, spread across domains", () => {
    const scores = fromValues(belief({ era: 0.9, form: 0.8 }));
    const rejected = QUIZ_IMAGES.filter((i) => i.axes.era > 0.6).slice(0, 2).map((i) => i.id);
    const board = moodboard(QUIZ_IMAGES, scores, { rejected });
    expect(board.length).toBeGreaterThanOrEqual(6);
    expect(board.length).toBeLessThanOrEqual(9);
    expect(new Set(board.map((b) => b.id)).size).toBe(board.length);
    for (const b of board) expect(rejected).not.toContain(b.id);
    const mean = board.reduce((s, b) => s + b.axes.era, 0) / board.length;
    expect(mean).toBeGreaterThan(0.3);
    const perDomain = new Map<string, number>();
    for (const b of board) perDomain.set(b.domain, (perDomain.get(b.domain) ?? 0) + 1);
    expect(Math.max(...perDomain.values())).toBeLessThanOrEqual(3);
  });
});

describe("compatibility (B11)", () => {
  const a = fromValues(belief({ warmth: 0.9, ornament: -0.9, era: 0.6 }));
  it("is 100 for the same profile, low for opposite ones, and 50 when there is nothing to compare", () => {
    expect(compatibility(a, a).percent).toBe(100);
    const opposite = fromValues(belief({ warmth: -0.9, ornament: 0.9, era: -0.6 }));
    const c = compatibility(a, opposite);
    expect(c.percent).toBeLessThan(35);
    expect(c.differ.map((d) => d.axis).sort()).toEqual(["era", "ornament", "warmth"]);
    expect(c.agree).toEqual([]);
    expect(compatibility(fromValues(belief({})), fromValues(belief({}))).percent).toBe(50);
  });
  it("explains where two profiles agree and differ, and is symmetric", () => {
    const b = fromValues(belief({ warmth: 0.9, ornament: 0.9 }));
    const c = compatibility(a, b);
    expect(c.agree.map((x) => x.axis)).toEqual(["warmth"]);
    expect(c.differ[0]).toMatchObject({ axis: "ornament", a: "Minimal", b: "Ornate" });
    expect(c.open).toContain("era");
    expect(c.summary).toMatch(/both lean warm/i);
    expect(c.summary).toMatch(/minimal against ornate/i);
    expect(compatibility(b, a).percent).toBe(c.percent);
  });
  it("picks an image pair that shows the difference", () => {
    const b = fromValues(belief({ ornament: 0.9 }));
    const c = compatibility(a, b);
    const t = tellingPair(c, QUIZ_IMAGES.slice(0, 30), QUIZ_IMAGES.slice(30, 60))!;
    expect(t.kind).toBe("differ");
    expect(t.axis).toBe("ornament");
    expect(t.a.axes.ornament).toBeLessThan(t.b.axes.ornament);
    expect(tellingPair(c, [], QUIZ_IMAGES)).toBeNull();
  });
});

describe("seeding a personal profile from a result", () => {
  it("produces a valid palette, dimensions and brief, with no image references", () => {
    const r = computeResult(randomHistory(12), 12);
    const s = seedFromResult(r);
    for (const p of s.palette) expect(tastePaletteEntrySchema.safeParse(p).success).toBe(true);
    expect(tasteDimensionsSchema.safeParse(s.dimensions).success).toBe(true);
    expect(s.style_brief).toContain(r.name);
    expect(s.change_note).toMatch(/Seeded from the taste quiz/);
    expect(s.typography.fonts).toHaveLength(2);
    expect(JSON.stringify(s)).not.toMatch(/q-\d{3}/);
  });
});

describe("recap arithmetic (B17, B18)", () => {
  const now = new Date("2026-12-12T10:00:00Z");
  it("parses months and years and refuses nonsense and the future", () => {
    const m = parsePeriod("2026-11", now)!;
    expect(m.kind).toBe("month");
    expect(m.label).toBe("November 2026");
    expect(m.from.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(m.to.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(parsePeriod("2026", now)!.to.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    for (const bad of ["2027-01", "2026-13", "abc", "", null, "2028", "26-11"]) expect(parsePeriod(bad, now)).toBeNull();
  });
  it("needs a minimum of activity", () => {
    const zero = { saved: 0, uploaded: 0, made: 0, approved: 0, rejected: 0, favourites: 0, exported: 0 };
    expect(enoughActivity(zero)).toBe(false);
    expect(enoughActivity({ ...zero, saved: MIN_RECAP_EVENTS - 1 })).toBe(false);
    expect(enoughActivity({ ...zero, saved: 3, made: 2 })).toBe(true);
  });
  it("describes how a profile moved", () => {
    const v1 = { version: 1, mood: [{ term: "calm" }, { term: "warm" }], palette: [{ hex: "#111111" }] };
    const v2 = { version: 2, mood: [{ term: "calm" }, { term: "graphic" }], palette: [{ hex: "#111111" }, { hex: "#ff0000" }] };
    const s = profileShift(v1, v2, 1);
    expect(s).toMatchObject({ changed: true, moodAdded: ["graphic"], moodDropped: ["warm"], coloursAdded: ["#ff0000"] });
    expect(profileShift(v1, v1, 0)).toMatchObject({ changed: false, summary: "The profile did not change." });
    expect(profileShift(null, v1, 1).summary).toMatch(/first time/);
    expect(profileShift(null, null, 0).summary).toMatch(/no taste profile/);
  });
  it("only lets owned, generated and CC0 images onto a card", () => {
    expect(isShareable({ license: "owned", origin: "upload" })).toBe(true);
    expect(isShareable({ license: "generated", origin: "generated" })).toBe(true);
    expect(isShareable({ license: "cc0", origin: "stock_openverse" })).toBe(true);
    expect(isShareable({ license: "third_party_saved", origin: "extension" })).toBe(false);
    expect(isShareable({ license: "unsplash", origin: "stock_unsplash", hotlink_url: "https://x" })).toBe(false);
    expect(isShareable({ license: "cc_by", origin: "stock_openverse" })).toBe(false);
    expect(topColours([{ palette: null }, { palette: [{ hex: "#aa0000", proportion: 1 }] }])).toHaveLength(1);
  });
});

describe("make and cards", () => {
  it("each of the four choices asks for four drafts and forbids drawn text", () => {
    for (const k of MAKE_KINDS) {
      const spec = MAKE_SPECS[k];
      expect(spec.parts.reduce((n, p) => n + p.outputs, 0)).toBe(MAKE_DRAFTS);
      for (const p of spec.parts) expect(p.prompt).toMatch(/No text, letters, logos or watermarks/);
      expect(existsSync(join(process.cwd(), "public", spec.image))).toBe(true);
    }
    expect(MAKE_SPECS.identity.parts.map((p) => p.role)).toEqual(["logo", "application"]);
  });
  it("offers story, portrait, square and link preview sizes", () => {
    expect(CARD_FORMATS.story).toMatchObject({ width: 1080, height: 1920 });
    expect(CARD_FORMATS.portrait).toMatchObject({ width: 1080, height: 1350 });
    expect(CARD_FORMATS.square).toMatchObject({ width: 1080, height: 1080 });
    expect(CARD_FORMATS.link).toMatchObject({ width: 1200, height: 630 });
  });
});
