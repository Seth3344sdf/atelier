import { describe, expect, it } from "vitest";
import { addTotals, cac, ctr, cvr, EMPTY_TOTALS, roas, type Totals } from "@/lib/performance/metrics";
import { detectFatigue, type DayPoint } from "@/lib/performance/fatigue";
import { median, normalCdf, quantile, sampleSizePerVariant, twoProportionZ, wilson } from "@/lib/performance/stats";
import { attributeTable, deriveAttributes, localNarrative, pairWinShare, type AttributeInput } from "@/lib/performance/attributes";
import { recommendExperiment } from "@/lib/performance/experiment";
import { abInstruction, AB_OPTIONS, AB_VARIABLES, isTopPerformer, localProposals, splitAndStop, variantName } from "@/lib/performance/variations";
import { predictRange, readiness, PREDICT, type EvidenceCreative } from "@/lib/performance/predict";
import { allowedSpend, confirmCap, evaluateStop, planChecklist, planCsv, validatePlan, type Plan } from "@/lib/performance/testplan";
import { aggregateBenchmarks, BENCHMARK, type WorkspaceCell } from "@/lib/performance/benchmarks";

const T = (p: Partial<Totals>): Totals => ({ ...EMPTY_TOTALS, ...p });

describe("CAC and ROAS", () => {
  it("CAC uses new customers and the spend that has them reported", () => {
    expect(cac(T({ spend: 1000, spend_with_new_customers: 800, new_customers: 40, conversions: 100 }))).toEqual({ value: 20, basis: "new_customers", n: 40 });
  });
  it("CAC falls back to conversions and says so", () => {
    expect(cac(T({ spend: 500, conversions: 25 }))).toEqual({ value: 20, basis: "conversions", n: 25 });
  });
  it("CAC is not available with nothing to divide by, and never divides by conversions when new customers were reported as zero", () => {
    expect(cac(T({ spend: 500 })).value).toBeNull();
    expect(cac(T({ spend: 500, new_customers: 0, spend_with_new_customers: 500, conversions: 10 }))).toEqual({ value: null, basis: "new_customers", n: 0 });
  });
  it("ROAS divides revenue by the spend that reported revenue and gives the coverage", () => {
    const r = roas(T({ spend: 1000, revenue: 1500, spend_with_revenue: 500 }));
    expect(r.value).toBe(3);
    expect(r.coverage).toBe(0.5);
  });
  it("ROAS says why it is missing", () => {
    expect(roas(T({ spend: 100 }))).toEqual({ value: null, missing: "no_revenue_reported", coverage: 0 });
    expect(roas(T({ revenue: 100 }))).toEqual({ value: null, missing: "no_spend", coverage: 0 });
  });
  it("adds totals without inventing revenue", () => {
    const a = addTotals(T({ spend: 1, first_day: "2026-10-02", last_day: "2026-10-05" }), T({ spend: 2, revenue: 5, first_day: "2026-10-01", last_day: "2026-10-03" }));
    expect(a).toMatchObject({ spend: 3, revenue: 5, first_day: "2026-10-01", last_day: "2026-10-05" });
    expect(addTotals(T({}), T({})).revenue).toBeNull();
    expect(ctr(T({}))).toBeNull();
    expect(cvr(T({ clicks: 10, conversions: 1 }))).toBe(0.1);
  });
});

describe("statistics", () => {
  it("normal CDF and the two-proportion test agree with known values", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 3);
    const t = twoProportionZ(200, 10000, 150, 10000)!;
    expect(t.z).toBeCloseTo(2.70, 1);
    expect(t.p).toBeLessThan(0.01);
    expect(twoProportionZ(1, 0, 1, 10)).toBeNull();
    expect(twoProportionZ(0, 10, 0, 10)).toBeNull();
  });
  it("Wilson interval contains the rate and narrows with n", () => {
    const a = wilson(20, 1000)!;
    const b = wilson(200, 10000)!;
    expect(a.low).toBeLessThan(0.02);
    expect(a.high).toBeGreaterThan(0.02);
    expect(b.high - b.low).toBeLessThan(a.high - a.low);
  });
  it("sample size matches the textbook figure and grows for smaller effects", () => {
    // 2% base, 20% relative lift, alpha 0.05, power 0.8: about 21,000 per arm.
    const n = sampleSizePerVariant(0.02, 0.2)!;
    expect(n).toBeGreaterThan(20000);
    expect(n).toBeLessThan(22500);
    expect(sampleSizePerVariant(0.02, 0.1)!).toBeGreaterThan(n * 3);
    expect(sampleSizePerVariant(0, 0.2)).toBeNull();
  });
  it("median and quantiles", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(quantile([1, 2, 3, 4, 5], 0.25)).toBe(2);
    expect(median([])).toBeNull();
  });
});

function series(days: number, f: (d: number) => { impressions: number; ctr: number; frequency?: number | null }): DayPoint[] {
  return Array.from({ length: days }, (_, d) => {
    const x = f(d);
    return { day: `2026-10-${String(d + 1).padStart(2, "0")}`, impressions: x.impressions, clicks: Math.round(x.impressions * x.ctr), frequency: x.frequency ?? null };
  });
}

describe("fatigue", () => {
  it("flags a clear drop against the creative's own first week, with rising frequency as support", () => {
    const f = detectFatigue(series(28, (d) => ({ impressions: 4000, ctr: 0.02 * Math.max(0.5, 1 - d * 0.02), frequency: 1.1 + d * 0.06 })));
    expect(f.status).toBe("fatigued");
    expect(f.change!).toBeLessThan(-0.25);
    expect(f.frequency?.rising).toBe(true);
    expect(f.reason).toMatch(/supports fatigue/);
    expect(f.baseline!.from).toBe("2026-10-01");
    expect(f.recent!.to).toBe("2026-10-28");
  });
  it("does not flag a steady creative", () => {
    const f = detectFatigue(series(28, () => ({ impressions: 4000, ctr: 0.02 })));
    expect(f.status).toBe("healthy");
    expect(f.frequency).toBeNull();
  });
  it("says watch for a moderate drop", () => {
    expect(detectFatigue(series(21, (d) => ({ impressions: 5000, ctr: d < 7 ? 0.02 : 0.0165 }))).status).toBe("watch");
  });
  it("says watch, not fatigued, when a big drop rests on too few clicks to be clear", () => {
    const f = detectFatigue(series(14, (d) => ({ impressions: 150, ctr: d < 7 ? 0.02 : 0.013 })));
    expect(f.status).toBe("watch");
    expect(f.reason).toMatch(/Not yet statistically clear/);
  });
  it("needs 14 delivery days and 1,000 impressions per window", () => {
    expect(detectFatigue(series(10, () => ({ impressions: 5000, ctr: 0.02 }))).status).toBe("not_enough_data");
    const thin = detectFatigue(series(20, () => ({ impressions: 100, ctr: 0.02 })));
    expect(thin.status).toBe("not_enough_data");
    expect(thin.reason).toMatch(/1,000 impressions/);
    // Days without delivery do not count.
    expect(detectFatigue([...series(13, () => ({ impressions: 5000, ctr: 0.02 })), { day: "2026-11-01", impressions: 0, clicks: 0, frequency: null }]).deliveryDays).toBe(13);
  });
});

const asset = (o: { lighting?: string; background?: string; palette?: string; tags?: string[]; text?: string | null; brand?: number | null }) => ({
  analysis: { lighting: o.lighting ?? "soft studio light", composition: "centred subject", background: o.background ?? "plain backdrop", subjects: ["bottle"], caption: "a bottle", typography_observed: o.text ?? null },
  palette: [{ hex: o.palette ?? "#c2512f", proportion: 1 }],
  tags: o.tags ?? [],
  brand_match: o.brand ?? null,
});
const input = (id: string, impressions: number, rate: number, a: ReturnType<typeof asset>): AttributeInput => ({
  creative_id: id, asset: a,
  totals: T({ impressions, clicks: Math.round(impressions * rate), conversions: Math.round(impressions * rate * 0.05), spend: impressions / 100, revenue: impressions / 50, spend_with_revenue: impressions / 100 }),
});

describe("visual characteristics", () => {
  it("derives yes/no attributes from the image analysis and palette", () => {
    const a = deriveAttributes(asset({ lighting: "Natural daylight from a window", background: "Kitchen interior", palette: "#2a4a8a", text: "SALE 20%", brand: 0.8, tags: ["woman"] }));
    expect(a).toMatchObject({ light_natural: true, light_studio: false, bg_scene: true, bg_plain: false, palette_cool: true, palette_warm: false, has_text: true, brand_high: true, subject_person: true });
    expect(deriveAttributes({ analysis: null, palette: null, tags: [], brand_match: null })).toMatchObject({ light_natural: null, palette_warm: null, brand_high: null, has_text: null });
    expect(deriveAttributes(asset({ text: "None" })).has_text).toBe(false);
  });

  const natural = ["a", "b", "c", "d"].map((id, i) => input(id, 20000, 0.024 + i * 0.001, asset({ lighting: "natural daylight", tags: ["outdoor"] })));
  const studio = ["e", "f", "g", "h"].map((id, i) => input(id, 20000, 0.015 + i * 0.001, asset({ lighting: "studio softbox" })));

  it("reports with / without, pooled rates, and clears the bar only with enough evidence", () => {
    const rows = attributeTable([...natural, ...studio]);
    const r = rows.find((x) => x.key === "light_natural")!;
    expect(r.with.creatives).toBe(4);
    expect(r.without.creatives).toBe(4);
    expect(r.with.impressions).toBe(80000);
    expect(r.with.ctr!).toBeGreaterThan(r.without.ctr!);
    expect(r.ctr.clears).toBe(true);
    expect(r.ctr.lift!).toBeGreaterThan(0.4);
    expect(r.variable).toBe("light");
    // The tag that splits the same way is compared too.
    expect(rows.find((x) => x.key === "tag:outdoor")?.with.creatives).toBe(4);
    // Rows that clear the bar come first.
    expect(rows[0]!.ctr.clears || rows[0]!.cvr.clears).toBe(true);
  });

  it("does not clear the bar with fewer than three creatives on a side, however large the gap", () => {
    const rows = attributeTable([...natural.slice(0, 2), ...studio]);
    const r = rows.find((x) => x.key === "light_natural")!;
    expect(r.enough).toBe(false);
    expect(r.ctr.clears).toBe(false);
    expect(r.ctr.note).toMatch(/Fewer than 3 creatives/);
  });

  it("does not clear the bar when one huge creative drives the pooled gap", () => {
    const skew = [
      input("a", 500000, 0.03, asset({ lighting: "natural daylight" })),
      input("b", 3000, 0.008, asset({ lighting: "natural daylight" })),
      input("c", 3000, 0.008, asset({ lighting: "natural daylight" })),
      ...studio,
    ];
    const r = attributeTable(skew).find((x) => x.key === "light_natural")!;
    expect(r.ctr.clears).toBe(false);
    expect(r.ctr.note).toMatch(/Not consistent creative by creative/);
  });

  it("needs the leading side to win three of four creative pairs", () => {
    expect(pairWinShare([3, 4], [1, 2])).toBe(1);
    expect(pairWinShare([1, 4], [2, 3])).toBe(0.5);
    expect(pairWinShare([2], [2])).toBe(0.5);
    expect(pairWinShare([], [1])).toBeNull();
    // Pooled CTR is higher with natural light, but only because of interleaved creatives of very different size.
    const mixed = [
      input("a", 200000, 0.03, asset({ lighting: "natural daylight" })),
      input("b", 20000, 0.012, asset({ lighting: "natural daylight" })),
      input("c", 20000, 0.019, asset({ lighting: "natural daylight" })),
      input("e", 20000, 0.015, asset({ lighting: "studio softbox" })),
      input("f", 20000, 0.018, asset({ lighting: "studio softbox" })),
      input("g", 20000, 0.021, asset({ lighting: "studio softbox" })),
    ];
    const r = attributeTable(mixed).find((x) => x.key === "light_natural")!;
    expect(r.ctr.lift!).toBeGreaterThan(0);
    expect(r.ctr.p!).toBeLessThan(0.01);
    expect(r.ctr.clears).toBe(false);
  });

  it("does not clear the bar on small samples", () => {
    const small = [...natural, ...studio].map((i) => ({ ...i, totals: T({ impressions: 200, clicks: i.totals.clicks > 400 ? 5 : 3 }) }));
    const r = attributeTable(small).find((x) => x.key === "light_natural")!;
    expect(r.ctr.clears).toBe(false);
    expect(r.ctr.note).toMatch(/Fewer than 1,000 impressions/);
  });

  it("the local narrative always gives n and calls it correlation", () => {
    const n = localNarrative(attributeTable([...natural, ...studio]), 8);
    expect(n.headline).toMatch(/across 8 linked creatives/);
    expect(n.findings[0]).toMatch(/across 4 creatives against .* across 4 without/);
    expect(n.caveat).toMatch(/correlations/);
    const empty = localNarrative([], 2);
    expect(empty.headline).toMatch(/Not enough linked creatives/);
    expect(empty.findings[0]).toMatch(/2 linked creatives so far/);
  });

  it("recommends testing the largest unproven gap, and sizes the budget from the workspace's own CTR and CPM", () => {
    const rows = attributeTable([...natural, ...studio]);
    const totals = T({ impressions: 160000, clicks: 3200, spend: 1600 });
    const e = recommendExperiment({ rows, tested: [], totals, linked: 8 });
    expect(AB_VARIABLES).toContain(e.variable);
    expect(e.variants_needed).toBe(2);
    expect(e.base_ctr).toBe(0.02);
    expect(e.impressions_per_variant).toBe(sampleSizePerVariant(0.02, 0.2));
    // CPM is 10, so budget = 2 variants x n x 10 / 1000.
    expect(e.budget).toBe(Math.ceil((e.impressions_per_variant! * 2 * 10) / 1000));
    expect(e.budget_note).toMatch(/20% relative difference/);
    const light = recommendExperiment({ rows: rows.filter((r) => r.key === "light_natural"), tested: [], totals, linked: 8 });
    expect(light).toMatchObject({ variable: "light", basis: "confirm_gap" });
    expect(light.evidence).toMatch(/still a correlation/);
  });

  it("skips variables already tested and falls back to the first untested one", () => {
    const rows = attributeTable([...natural, ...studio]).filter((r) => r.key === "light_natural");
    const e = recommendExperiment({ rows, tested: ["light", "background"], totals: T({}), linked: 2 });
    expect(e).toMatchObject({ variable: "crop", basis: "untested", budget: null, impressions_per_variant: null });
    expect(e.evidence).toMatch(/Only 2 creatives are linked/);
    expect(e.budget_note).toMatch(/Import results/);
  });

  it("local proposals: three, one variable each, toward the better side, saying what the evidence is", () => {
    const rows = attributeTable([...natural, ...studio]);
    const p = localProposals({ name: "x", attrs: deriveAttributes(studio[0]!.asset) }, rows);
    expect(p).toHaveLength(3);
    expect(new Set(p.map((x) => x.title.split(":")[0])).size).toBe(3);
    expect(p[0]!.why).toMatch(/correlation/);
    expect(p.at(-1)!.why).toMatch(/exploration, not a prediction/);
    for (const x of p) expect(x.prompt.length).toBeGreaterThan(20);
  });
});

describe("A/B variants", () => {
  it("each instruction changes one thing and holds the rest", () => {
    for (const v of AB_VARIABLES) {
      expect(AB_OPTIONS[v]).toHaveLength(3);
      const ins = abInstruction(v, 0);
      expect(ins.prompt).toMatch(/Change nothing else\.$/);
      expect(ins.prompt).toMatch(/exactly as they are/);
    }
    expect(abInstruction("headline_area", 1).prompt).toMatch(/Add no text/);
    expect(() => abInstruction("crop", 7)).toThrow();
  });
  it("names variants and splits evenly with a sized stopping rule", () => {
    expect(variantName("Linen shirt", "background", 0, "")).toBe("Linen shirt / background / A (control)");
    expect(variantName("Linen shirt", "background", 1, "Dark backdrop")).toBe("Linen shirt / background / B dark backdrop");
    const s = splitAndStop(3, 0.02);
    expect(s.split).toEqual([34, 33, 33]);
    expect(s.impressions_per_variant).toBe(sampleSizePerVariant(0.02, 0.2));
    expect(s.stopping_rule).toMatch(/Do not stop early/);
    expect(splitAndStop(2, null).stopping_rule).toMatch(/rule of thumb, not a calculation/);
  });
  it("top performers need enough impressions and clicks and at least the workspace CTR", () => {
    expect(isTopPerformer({ impressions: 5000, clicks: 150, ctr: 0.03 }, 0.02)).toBe(true);
    expect(isTopPerformer({ impressions: 500, clicks: 30, ctr: 0.06 }, 0.02)).toBe(false);
    expect(isTopPerformer({ impressions: 5000, clicks: 60, ctr: 0.012 }, 0.02)).toBe(false);
  });
});

describe("performance estimate", () => {
  const vec = (a: number) => [Math.cos(a), Math.sin(a), 0];
  const cs = (n: number, impressions = 5000, conv = 20): EvidenceCreative[] =>
    Array.from({ length: n }, (_, i) => ({ creative_id: `c${i}`, name: `C${i}`, embedding: vec(i * 0.2), impressions, clicks: Math.round(impressions * (0.01 + i * 0.002)), conversions: conv }));
  it("stays off below the thresholds and reports progress", () => {
    const r = readiness(cs(5));
    expect(r).toEqual({ ready: false, creatives: { have: 5, need: PREDICT.minCreatives }, conversions: { have: 100, need: PREDICT.minConversions } });
    expect(predictRange(vec(0), cs(5))).toBeNull();
    expect(readiness(cs(10, 5000, 5)).ready).toBe(false);
    // Creatives under 1,000 impressions or without an embedding do not count.
    expect(readiness(cs(10, 500)).creatives.have).toBe(0);
  });
  it("gives a range from the five most similar creatives, never a point", () => {
    const p = predictRange(vec(0), cs(10))!;
    expect(p.based_on.creatives).toBe(5);
    expect(p.neighbours.map((n) => n.creative_id)).toEqual(["c0", "c1", "c2", "c3", "c4"]);
    expect(p.ctr.low).toBeCloseTo(0.01, 3);
    expect(p.ctr.high).toBeCloseTo(0.018, 3);
    expect(p.ctr.high).toBeGreaterThan(p.ctr.low);
    expect(p.based_on.impressions).toBe(25000);
    expect(predictRange(vec(0), cs(10), "c0")!.neighbours[0]!.creative_id).toBe("c1");
  });
  it("gives no range when fewer than three past creatives are similar enough", () => {
    // Pointing the other way: every cosine is below 0.5.
    expect(predictRange(vec(Math.PI), cs(10))).toBeNull();
    // Only c0..c2 are within 60 degrees of this target.
    const p = predictRange(vec(-0.6), cs(10))!;
    expect(p.neighbours.map((n) => n.creative_id)).toEqual(["c0", "c1", "c2"]);
    expect(p.based_on.creatives).toBe(3);
  });
});

describe("test plans and spending controls", () => {
  const plan: Plan = {
    name: "Background test", platform: "meta", currency: "USD", daily_cap: 50, total_cap: 300, end_date: "2026-12-20",
    variants: [{ label: "A (control)" }, { label: "B dark backdrop" }], stop_rules: { max_cost_per_conversion: 40, min_ctr: 0.005, min_impressions: 1000 },
  };
  it("validates caps, dates and variants", () => {
    expect(validatePlan(plan, "2026-12-11")).toEqual([]);
    expect(validatePlan({ ...plan, total_cap: 20 }, "2026-12-11")).toContain("The total cap cannot be lower than the daily cap.");
    expect(validatePlan({ ...plan, end_date: "2026-12-11" }, "2026-12-11")).toContain("The end date must be after today.");
    expect(validatePlan({ ...plan, variants: [plan.variants[0]!] }, "2026-12-11")).toContain("A test needs at least two variants.");
    expect(validatePlan({ ...plan, daily_cap: 0 }, "2026-12-11").length).toBeGreaterThan(0);
  });
  it("never allows more than the daily cap, the total cap, or anything after the end date", () => {
    expect(allowedSpend(plan, { today: "2026-12-12", spend_total: 0, spend_today: 0 })).toBe(50);
    expect(allowedSpend(plan, { today: "2026-12-12", spend_total: 100, spend_today: 42.5 })).toBe(7.5);
    expect(allowedSpend(plan, { today: "2026-12-18", spend_total: 290, spend_today: 0 })).toBe(10);
    expect(allowedSpend(plan, { today: "2026-12-18", spend_total: 300, spend_today: 0 })).toBe(0);
    expect(allowedSpend(plan, { today: "2026-12-18", spend_total: 340, spend_today: 60 })).toBe(0);
    expect(allowedSpend(plan, { today: "2026-12-21", spend_total: 10, spend_today: 0 })).toBe(0);
  });
  it("stops everything at the total cap or after the end date", () => {
    const v = [{ label: "A (control)", spend: 150, impressions: 9000, clicks: 180, conversions: 6 }, { label: "B dark backdrop", spend: 150, impressions: 9000, clicks: 170, conversions: 5 }];
    const cap = evaluateStop(plan, { today: "2026-12-15", spend_total: 300, spend_today: 20, variants: v });
    expect(cap.stop).toBe(true);
    expect(cap.allowed_today).toBe(0);
    expect(cap.reasons[0]).toMatch(/Total cap reached/);
    expect(evaluateStop(plan, { today: "2026-12-21", spend_total: 100, spend_today: 0, variants: v }).reasons[0]).toMatch(/End date/);
  });
  it("pauses a variant over the cost limit or under the CTR floor, only after the minimum impressions", () => {
    const d = evaluateStop({ ...plan, variants: [...plan.variants, { label: "C" }, { label: "D" }] }, {
      today: "2026-12-13", spend_total: 120, spend_today: 10,
      variants: [
        { label: "A (control)", spend: 30, impressions: 3000, clicks: 60, conversions: 2 },
        { label: "B dark backdrop", spend: 45, impressions: 3000, clicks: 50, conversions: 1 },
        { label: "C", spend: 30, impressions: 3000, clicks: 9, conversions: 1 },
        { label: "D", spend: 15, impressions: 400, clicks: 0, conversions: 0 },
      ],
    });
    expect(d.stop).toBe(false);
    expect(d.pause_variants.map((p) => p.label)).toEqual(["B dark backdrop", "C"]);
    expect(d.pause_variants[0]!.reason).toMatch(/Cost per conversion 45.00/);
    expect(d.pause_variants[1]!.reason).toMatch(/CTR 0.30%/);
    expect(d.allowed_today).toBe(40);
  });
  it("stops when fewer than two variants remain, and treats spend without a conversion as over the limit", () => {
    const d = evaluateStop(plan, { today: "2026-12-13", spend_total: 100, spend_today: 10, variants: [
      { label: "A (control)", spend: 30, impressions: 3000, clicks: 60, conversions: 2 },
      { label: "B dark backdrop", spend: 70, impressions: 5000, clicks: 60, conversions: 0 },
    ] });
    expect(d.pause_variants[0]!.reason).toMatch(/no conversion/);
    expect(d.stop).toBe(true);
    expect(d.reasons[0]).toMatch(/Fewer than two variants/);
  });
  it("launch needs the total cap typed exactly", () => {
    expect(confirmCap("300", plan)).toBe(true);
    expect(confirmCap("$300.00", plan)).toBe(true);
    expect(confirmCap(" 300.0 ", plan)).toBe(true);
    expect(confirmCap("3000", plan)).toBe(false);
    expect(confirmCap("299.99", plan)).toBe(false);
    expect(confirmCap("", plan)).toBe(false);
    expect(confirmCap("yes", plan)).toBe(false);
    expect(confirmCap("300abc", plan)).toBe(false);
  });
  it("exports the plan as CSV and a checklist with the caps in it", () => {
    const csv = planCsv(plan).split("\n");
    expect(csv[0]).toMatch(/^test_name,platform,variant/);
    expect(csv).toHaveLength(4);
    expect(csv[1]).toBe("Background test,meta,A (control),,25,50,300,USD,2026-12-20,40,0.005,1000");
    const list = planChecklist(plan);
    expect(list[0]).toMatch(/spending limit of 300.00 USD/);
    expect(list.join(" ")).toMatch(/daily budget of 25.00 USD/);
    expect(list.join(" ")).toMatch(/pause an ad set after 1,000 impressions/);
  });
});

describe("industry benchmarks", () => {
  const cell = (ws: string, ctrRate: number, o: Partial<WorkspaceCell> = {}): WorkspaceCell => ({
    workspace_id: ws, industry: "beauty", platform: "meta", impressions: 100000, clicks: Math.round(100000 * ctrRate), conversions: 50, spend_with_revenue: 1000, revenue: 2500, ...o,
  });
  it("hides a cell with fewer than five contributing workspaces", () => {
    const rows = ["a", "b", "c", "d"].map((w, i) => cell(w, 0.01 + i * 0.002));
    const [c] = aggregateBenchmarks(rows, "beauty", ["meta"]);
    expect(c).toEqual({ industry: "beauty", platform: "meta", workspaces: null, shown: false, ctr: null, cvr: null, roas: null });
  });
  it("shows the median and middle half once five contribute", () => {
    const rows = ["a", "b", "c", "d", "e"].map((w, i) => cell(w, 0.01 + i * 0.002));
    const [c, tiktok] = aggregateBenchmarks(rows, "beauty", ["meta", "tiktok"]);
    expect(c!.shown).toBe(true);
    expect(c!.workspaces).toBe(BENCHMARK.minWorkspaces);
    expect(c!.ctr!.median).toBeCloseTo(0.014, 4);
    expect(c!.ctr!.p25).toBeCloseTo(0.012, 4);
    expect(c!.roas!.median).toBe(2.5);
    expect(tiktok!.shown).toBe(false);
  });
  it("does not count thin workspaces, other industries, or one workspace twice", () => {
    const rows = [
      ...["a", "b", "c", "d"].map((w) => cell(w, 0.01)),
      cell("e", 0.01, { impressions: 500, clicks: 5 }),
      cell("f", 0.01, { industry: "fashion" }),
      cell("a", 0.02),
    ];
    expect(aggregateBenchmarks(rows, "beauty", ["meta"])[0]!.shown).toBe(false);
  });
  it("leaves ROAS out when fewer than five workspaces report revenue", () => {
    const rows = ["a", "b", "c", "d", "e"].map((w, i) => cell(w, 0.01, i < 2 ? {} : { revenue: null, spend_with_revenue: 0 }));
    const [c] = aggregateBenchmarks(rows, "beauty", ["meta"]);
    expect(c!.ctr).not.toBeNull();
    expect(c!.roas).toBeNull();
  });
});
