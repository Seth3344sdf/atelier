import { describe, expect, it } from "vitest";
import { scaleRect } from "../src/lib/crop";
import { qualifies } from "../src/lib/qualifies";

describe("scaleRect", () => {
  it("scales CSS px to device px", () => {
    expect(scaleRect({ x: 10, y: 20, width: 100, height: 50, devicePixelRatio: 2 }, 4000, 3000)).toEqual({ x: 20, y: 40, width: 200, height: 100 });
  });
  it("clamps to the captured bitmap", () => {
    expect(scaleRect({ x: 900, y: 700, width: 300, height: 300, devicePixelRatio: 1 }, 1000, 800)).toEqual({ x: 900, y: 700, width: 100, height: 100 });
  });
});

describe("hover button eligibility", () => {
  it("requires both sides ≥ min size", () => {
    expect(qualifies({ width: 150, height: 150, src: "https://x/y.jpg" }, 150)).toBe(true);
    expect(qualifies({ width: 149, height: 400, src: "https://x/y.jpg" }, 150)).toBe(false);
    expect(qualifies({ width: 400, height: 400, src: "" }, 150)).toBe(false);
  });
});
