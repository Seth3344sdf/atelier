import { describe, expect, it } from "vitest";
import { creditsFor, FOUNDING, monthlyCreditsFor, PLANS, seedMeter, SEED_REQUIREMENTS } from "../src";

describe("plans", () => {
  it("match the published prices and credits", () => {
    expect([PLANS.free.priceMonthlyUsd, PLANS.free.monthlyCredits]).toEqual([0, 10]);
    expect([PLANS.creator.priceMonthlyUsd, PLANS.creator.monthlyCredits]).toEqual([12, 100]);
    expect([PLANS.pro.priceMonthlyUsd, PLANS.pro.monthlyCredits]).toEqual([39, 400]);
    expect([PLANS.team.priceMonthlyUsd, PLANS.team.perSeat]).toEqual([29, true]);
  });

  it("gives Team credits per seat and other plans a flat amount", () => {
    expect(monthlyCreditsFor("team", 4)).toBe(4 * PLANS.team.monthlyCredits);
    expect(monthlyCreditsFor("team", 0)).toBe(PLANS.team.monthlyCredits);
    expect(monthlyCreditsFor("pro", 5)).toBe(400);
  });

  it("charges drafts half (rounded up) and upscales double", () => {
    expect(creditsFor("generate", 4, "final")).toBe(4);
    expect(creditsFor("generate", 3, "draft")).toBe(2);
    expect(creditsFor("upscale", 1, "draft")).toBe(2);
    expect(() => creditsFor("generate", 0, "final")).toThrow();
  });

  it("founding offer: 50 brands, 6 months free, 50% off for life", () => {
    expect(FOUNDING).toMatchObject({ maxBrands: 50, freeMonths: 6, lifetimeDiscountPercent: 50 });
  });
});

describe("seed meter", () => {
  const full = { inspiration: 20, pastWork: 10, productPhotos: 5, logo: 1, colors: 1, fonts: 1, neverExamples: 3 };

  it("is 100% exactly at the onboarding requirements", () => {
    expect(full).toEqual({ ...SEED_REQUIREMENTS });
    const m = seedMeter(full);
    expect(m.percent).toBe(100);
    expect(m.items.every((i) => i.done)).toBe(true);
  });

  it("doesn't let extra inspiration make up for missing past work", () => {
    const m = seedMeter({ ...full, inspiration: 200, pastWork: 0 });
    expect(m.percent).toBe(Math.round((41 - 10) / 41 * 100));
    expect(m.items.find((i) => i.key === "pastWork")!.done).toBe(false);
  });

  it("is 0% when empty", () => {
    expect(seedMeter({ inspiration: 0, pastWork: 0, productPhotos: 0, logo: 0, colors: 0, fonts: 0, neverExamples: 0 }).percent).toBe(0);
  });
});
