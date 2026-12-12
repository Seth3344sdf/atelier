/** The adaptive quiz: pair selection, belief updates, held-out evaluation. Pure logic, no database. */
import { describe, expect, it } from "vitest";
import { AXES, rng, zeroVector, type AxisVector, type QuizImage } from "@/lib/dna/axes";
import { QUIZ_LENGTH, QUIZ_PLAN, applyAnswer, beliefFrom, holdoutAccuracy, mostUncertainAxis, nextQuestion, pLeft, predict, priorBelief, type Answered, type Choice } from "@/lib/dna/adaptive";
import { QUIZ_IMAGES } from "@/lib/dna/quiz-set";
import { computeResult } from "@/lib/dna/result";

const byId = new Map(QUIZ_IMAGES.map((i) => [i.id, i]));
const vec = (p: Partial<AxisVector>): AxisVector => ({ ...zeroVector(), ...p });

/** A simulated person: a hidden preference vector and a little noise. */
function play(pref: AxisVector, seed: number, opts: { noise?: number; choose?: (i: number) => Choice | null } = {}): Answered[] {
  const history: Answered[] = [];
  const r = rng(seed + 999);
  for (;;) {
    const q = nextQuestion(QUIZ_IMAGES, history, seed);
    if (!q) break;
    const l = byId.get(q.left)!, rr = byId.get(q.right)!;
    let u = 0;
    for (const a of AXES) u += pref[a] * (l.axes[a] - rr.axes[a]);
    u += (r() - 0.5) * (opts.noise ?? 0.2);
    const choice = opts.choose?.(q.index) ?? (u >= 0 ? "left" : "right");
    history.push({ left: q.left, right: q.right, strategy: q.strategy, holdout: q.holdout, predicted: q.predicted, choice });
  }
  return history;
}

describe("the quiz image set", () => {
  it("has 60 to 90 labelled, credited, public-domain images across every domain", () => {
    expect(QUIZ_IMAGES.length).toBeGreaterThanOrEqual(60);
    expect(QUIZ_IMAGES.length).toBeLessThanOrEqual(90);
    for (const i of QUIZ_IMAGES) {
      expect(["Public domain", "CC0"]).toContain(i.license);
      expect(i.page).toMatch(/^https:\/\/commons\.wikimedia\.org\//);
      expect(i.title.length).toBeGreaterThan(2);
      expect(i.creator.length).toBeGreaterThan(1);
      expect(i.palette.length).toBeGreaterThanOrEqual(3);
      expect(AXES.some((a) => i.axes[a] !== 0)).toBe(true);
      for (const a of AXES) expect(Math.abs(i.axes[a])).toBeLessThanOrEqual(1);
    }
    expect(new Set(QUIZ_IMAGES.map((i) => i.domain)).size).toBe(6);
    // Both ends of every axis are represented, so each axis can be asked about.
    for (const a of AXES) {
      expect(QUIZ_IMAGES.filter((i) => i.axes[a] >= 0.4).length).toBeGreaterThanOrEqual(8);
      expect(QUIZ_IMAGES.filter((i) => i.axes[a] <= -0.4).length).toBeGreaterThanOrEqual(8);
    }
  });
});

describe("pair selection", () => {
  it("asks QUIZ_LENGTH questions, never repeats an image, and follows the plan", () => {
    const h = play(vec({ warmth: 1, ornament: -1 }), 7);
    expect(h).toHaveLength(QUIZ_LENGTH);
    const seen = h.flatMap((x) => [x.left, x.right]);
    expect(new Set(seen).size).toBe(seen.length);
    expect(h.map((x) => x.strategy)).toEqual(QUIZ_PLAN);
    expect(h.filter((x) => x.holdout)).toHaveLength(QUIZ_PLAN.filter((s) => s === "holdout").length);
    expect(nextQuestion(QUIZ_IMAGES, h, 7)).toBeNull();
  });

  it("is deterministic for a seed and a history, and differs between seeds", () => {
    const a = nextQuestion(QUIZ_IMAGES, [], 42)!, b = nextQuestion(QUIZ_IMAGES, [], 42)!;
    expect(a).toEqual(b);
    const firsts = new Set([1, 2, 3, 4, 5, 6].map((s) => { const q = nextQuestion(QUIZ_IMAGES, [], s)!; return [q.left, q.right].sort().join(); }));
    expect(firsts.size).toBeGreaterThan(1);
  });

  it("adapts: two people with different answers are shown different pairs", () => {
    const a = play(vec({ era: 1, form: 1 }), 11), b = play(vec({ era: -1, form: -1 }), 11);
    expect(a[0]!.left).toBe(b[0]!.left); // same seed, same first pair
    expect(a.slice(2).map((x) => x.left + x.right)).not.toEqual(b.slice(2).map((x) => x.left + x.right));
  });

  it("an isolating pair differs most on the axis the model knows least about", () => {
    let belief = priorBelief();
    // Teach everything except "light".
    for (const a of AXES) if (a !== "light") belief = applyAnswer(belief, vec({ [a]: 1 }), vec({ [a]: -1 }), "left");
    expect(mostUncertainAxis(belief)).toBe("light");
    const history: Answered[] = AXES.filter((a) => a !== "light").map(() => ({ left: "x", right: "y", strategy: "explore", holdout: false, predicted: "left", choice: "skip" }));
    void history;
    const custom: QuizImage[] = QUIZ_IMAGES.slice(0, 40);
    const q = nextQuestion(custom, [], 3, ["isolate"])!; // prior: all equal, earliest axis (warmth) is isolated
    const l = custom.find((i) => i.id === q.left)!, r = custom.find((i) => i.id === q.right)!;
    const d = AXES.map((a) => Math.abs(l.axes[a] - r.axes[a]));
    expect(d[0]).toBeGreaterThanOrEqual(1);
    expect(d[0]).toBeGreaterThan(d.slice(1).reduce((s, x) => s + x, 0) / 6);
  });

  it("records a guess for every question before the answer", () => {
    for (const h of play(vec({ chroma: 1 }), 5)) expect(["left", "right"]).toContain(h.predicted);
  });
});

describe("belief updates", () => {
  it("moves towards what was picked and shrinks uncertainty only on axes that differed", () => {
    const b = applyAnswer(priorBelief(), vec({ warmth: 1 }), vec({ warmth: -1 }), "left");
    expect(b.mean.warmth).toBeGreaterThan(0.5);
    expect(b.variance.warmth).toBeLessThan(1);
    expect(b.mean.form).toBe(0);
    expect(b.variance.form).toBe(1);
    expect(applyAnswer(priorBelief(), vec({ warmth: 1 }), vec({ warmth: -1 }), "right").mean.warmth).toBeLessThan(-0.5);
  });

  it("a skip teaches nothing and 'neither' counts lightly against what the pair shares", () => {
    expect(applyAnswer(priorBelief(), vec({ warmth: 1 }), vec({ warmth: -1 }), "skip")).toEqual(priorBelief());
    const n = applyAnswer(priorBelief(), vec({ ornament: 1, warmth: 1 }), vec({ ornament: 1, warmth: -1 }), "neither");
    expect(n.mean.ornament).toBeLessThan(0);
    expect(Math.abs(n.mean.ornament)).toBeLessThan(0.5);
    expect(n.mean.warmth).toBe(0);
  });

  it("held-out answers never change the belief", () => {
    const h = play(vec({ warmth: 1, light: -1 }), 21);
    const flipped = h.map((x) => (x.holdout ? { ...x, choice: (x.choice === "left" ? "right" : "left") as Choice } : x));
    expect(beliefFrom(byId, flipped)).toEqual(beliefFrom(byId, h));
    expect(computeResult(flipped, 21).scores).toEqual(computeResult(h, 21).scores);
  });

  it("prediction confidence grows with evidence", () => {
    const l = vec({ warmth: 1 }), r = vec({ warmth: -1 });
    expect(predict(priorBelief(), l, r).confidence).toBe(0);
    const b = applyAnswer(applyAnswer(priorBelief(), l, r, "left"), l, r, "left");
    expect(pLeft(b, l, r)).toBeGreaterThan(0.8);
    expect(predict(b, l, r).side).toBe("left");
  });
});

describe("what the quiz learns", () => {
  it("finds a consistent preference and does not invent one from random answers", () => {
    const pref = vec({ ornament: -1, chroma: -1 });
    let found = 0, wrongWay = 0, invented = 0, clearInvented = 0;
    const N = 200;
    for (let seed = 1; seed <= N; seed++) {
      for (const s of computeResult(play(pref, seed), seed).scores) {
        if (pref[s.axis] === 0 || s.lean === "balanced") continue;
        if (Math.sign(s.value) === Math.sign(pref[s.axis])) found++; else wrongWay++;
      }
      const r = rng(seed * 31);
      for (const s of computeResult(play(zeroVector(), seed, { choose: () => (r() < 0.5 ? "left" : "right") }), seed).scores) {
        if (s.lean !== "balanced") invented++;
        if (s.lean === "clear") clearInvented++;
      }
    }
    expect(found / (N * 2)).toBeGreaterThan(0.65); // the real leans are named most of the time
    expect(wrongWay).toBe(0); // and never the wrong way round
    expect(invented / (N * 7)).toBeLessThan(0.28); // a coin-tosser gets a lean on few axes
    expect(clearInvented / (N * 7)).toBeLessThan(0.12); // and a "clear" one on very few
  });

  it("predicts held-out pairs better than chance for consistent people, and only held-out pairs are counted", () => {
    let correct = 0, total = 0;
    const prefs = [vec({ ornament: -1, chroma: -1 }), vec({ era: 1, form: 1 }), vec({ warmth: 1, ornament: 1 }), vec({ energy: 1, chroma: 1 }), vec({ light: -1, energy: -1 })];
    for (let seed = 1; seed <= 60; seed++) {
      const h = play(prefs[seed % prefs.length]!, seed, { noise: 0.1 });
      const acc = holdoutAccuracy(h);
      expect(acc.total).toBeLessThanOrEqual(QUIZ_PLAN.filter((s) => s === "holdout").length);
      correct += acc.correct;
      total += acc.total;
    }
    expect(total).toBeGreaterThan(200);
    expect(correct / total).toBeGreaterThan(0.62);
  });

  it("skips and 'neither' on held-out pairs are left out of the accuracy", () => {
    const h = play(vec({ warmth: 1 }), 9, { choose: (i) => (QUIZ_PLAN[i] === "holdout" ? (i % 2 ? "skip" : "neither") : null) });
    expect(holdoutAccuracy(h)).toEqual({ correct: 0, total: 0 });
  });

  it("two people with opposite picks get different profiles, names and boards", () => {
    const a = computeResult(play(vec({ ornament: -1, chroma: -1, energy: -1 }), 4), 4);
    const b = computeResult(play(vec({ ornament: 1, chroma: 1, energy: 1 }), 4), 4);
    expect(a.name).not.toBe(b.name);
    expect(a.moodboard).not.toEqual(b.moodboard);
    expect(a.scores.find((s) => s.axis === "ornament")!.value).toBeLessThan(0);
    expect(b.scores.find((s) => s.axis === "ornament")!.value).toBeGreaterThan(0);
  });
});
