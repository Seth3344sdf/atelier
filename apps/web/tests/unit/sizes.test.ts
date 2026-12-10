import { describe, expect, it } from "vitest";
import {
  closestAspectRatio,
  exportFileName,
  fitStrategy,
  generationSizeForRatio,
  resolveSize,
  smartCropRect,
  SIZE_PRESETS,
  SOCIAL_PRESET_IDS,
} from "@atelier/shared";

describe("size presets", () => {
  it("has the exact pixel sizes from the spec", () => {
    const px = Object.fromEntries(SIZE_PRESETS.map((p) => [p.id, `${p.width}x${p.height}`]));
    expect(px).toMatchObject({
      ig_post: "1080x1350", ig_square: "1080x1080", story: "1080x1920", fb_feed: "1080x1350",
      fb_ig_landscape: "1200x628", linkedin_post: "1200x1200", linkedin_landscape: "1200x627",
      x_post: "1600x900", pinterest_pin: "1000x1500", youtube_thumb: "1280x720",
      display_300x250: "300x250", display_728x90: "728x90", display_160x600: "160x600",
    });
    expect(SOCIAL_PRESET_IDS).toHaveLength(10);
  });

  it("resolves custom sizes and clamps them", () => {
    expect(resolveSize("custom:800x600")).toEqual({ id: "custom:800x600", width: 800, height: 600 });
    expect(resolveSize("custom", { width: 10, height: 99999 })).toEqual({ id: "custom:64x4096", width: 64, height: 4096 });
    expect(() => resolveSize("nope")).toThrow();
  });

  it("maps presets to the closest supported aspect ratio", () => {
    expect(closestAspectRatio(1080, 1350)).toBe("4:5");
    expect(closestAspectRatio(1080, 1920)).toBe("9:16");
    expect(closestAspectRatio(1600, 900)).toBe("16:9");
    expect(closestAspectRatio(1000, 1500)).toBe("2:3");
    expect(closestAspectRatio(1200, 628)).toBe("16:9");
    expect(closestAspectRatio(728, 90)).toBe("21:9");
  });

  it("native generation sizes are multiples of 16 with the right orientation", () => {
    const s = generationSizeForRatio("4:5");
    expect(s.width % 16).toBe(0);
    expect(s.height % 16).toBe(0);
    expect(s.height).toBeGreaterThan(s.width);
  });

  it("chooses crop vs expand by crop fraction", () => {
    expect(fitStrategy(1080, 1350, 1080, 1080).mode).toBe("crop");
    expect(fitStrategy(1080, 1350, 728, 90).mode).toBe("expand");
  });

  it("smart crop centres on the subject and keeps it visible", () => {
    const r = smartCropRect(2000, 1000, 1000, 1000, { x: 0.05, y: 0.2, width: 0.2, height: 0.5 });
    expect(r.width).toBe(1000);
    expect(r.x).toBe(0);
    expect(r.subjectFullyVisible).toBe(true);
    const r2 = smartCropRect(2000, 1000, 1000, 1000, { x: 0.8, y: 0.2, width: 0.15, height: 0.5 });
    expect(r2.x).toBe(1000);
    expect(r2.subjectFullyVisible).toBe(true);
    const wide = smartCropRect(2000, 1000, 1000, 1000, { x: 0.1, y: 0.1, width: 0.8, height: 0.8 });
    expect(wide.subjectFullyVisible).toBe(false);
  });

  it("builds export file names as brand_campaign_preset_WxH.ext", () => {
    expect(exportFileName("Sol & Sand", "Summer Launch", "ig_post", 1080, 1350, "png")).toBe("sol-sand_summer-launch_ig_post_1080x1350.png");
  });
});
