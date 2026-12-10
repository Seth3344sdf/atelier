import { describe, expect, it } from "vitest";
import { creditsFor, monthlyCreditsFor, PLANS } from "@atelier/shared";
import { kindForMode, outputsFor } from "@/lib/generation";

describe("credit pricing", () => {
  it("1 credit = 1 standard image", () => {
    expect(creditsFor("generate", 4, "final")).toBe(4);
    expect(creditsFor("variation", 1, "final")).toBe(1);
  });
  it("drafts cost half, rounded up", () => {
    expect(creditsFor("generate", 4, "draft")).toBe(2);
    expect(creditsFor("generate", 3, "draft")).toBe(2);
  });
  it("upscale costs 2", () => {
    expect(creditsFor("upscale", 1, "final")).toBe(2);
  });
  it("rejects invalid output counts", () => {
    expect(() => creditsFor("generate", 0, "final")).toThrow();
    expect(() => creditsFor("generate", 1.5, "final")).toThrow();
  });
  it("plans match the pricing", () => {
    expect(PLANS.creator.priceMonthlyUsd).toBe(12);
    expect(PLANS.creator.monthlyCredits).toBe(100);
    expect(PLANS.pro.priceMonthlyUsd).toBe(39);
    expect(PLANS.pro.monthlyCredits).toBe(400);
    expect(PLANS.team.priceMonthlyUsd).toBe(29);
    expect(monthlyCreditsFor("team", 3)).toBe(900);
  });
  it("single-output modes and kind mapping", () => {
    expect(outputsFor("expand", 4)).toBe(1);
    expect(outputsFor("generate", 4)).toBe(4);
    expect(kindForMode("references")).toBe("generate");
  });
});
