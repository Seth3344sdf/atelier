import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { compositeProtected, hardenAlpha, verifyProtected } from "@/lib/editor/protect-pixels";
import { applyGains, boxMaskSvg, matchLightGains, meanRgb, textLayersSvg } from "@/lib/editor/composite";
import { logoLayer, productLayer } from "@/lib/editor/protect";
import { compositeOnBackground } from "@/lib/editor/background";
import { applyGrade, renderTextLayers, toSize } from "@/lib/editor/local";

const W = 40, H = 30;
/** Deterministic noise so every pixel is distinct enough to notice a change. */
const noise = (seed: number, channels: 3 | 4) => Uint8Array.from({ length: W * H * channels }, (_, i) => (channels === 4 && i % 4 === 3 ? 255 : (i * 7919 + seed * 104729) % 251));
const png = (raw: Uint8Array, channels: 3 | 4, w = W, h = H) => sharp(Buffer.from(raw.buffer), { raw: { width: w, height: h, channels } }).png().toBuffer();
const rawOf = async (buf: Buffer) => new Uint8Array((await sharp(buf).ensureAlpha().raw().toBuffer()).buffer);

function layerWithBox(x0: number, y0: number, x1: number, y1: number, seed = 5): Uint8Array {
  const l = noise(seed, 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) l[(y * W + x) * 4 + 3] = x >= x0 && x < x1 && y >= y0 && y < y1 ? 255 : 0;
  return l;
}

describe("protected pixels", () => {
  it("hardens alpha to 0 or 255 and counts the opaque pixels", () => {
    const px = Uint8Array.from([1, 2, 3, 0, 1, 2, 3, 127, 1, 2, 3, 128, 1, 2, 3, 255]);
    expect(hardenAlpha(px)).toBe(2);
    expect([px[3], px[7], px[11], px[15]]).toEqual([0, 0, 255, 255]);
  });
  it("after compositing, every protected pixel is identical to the layer and nothing else moved", () => {
    const edit = noise(1, 4), layer = layerWithBox(10, 8, 30, 22);
    const out = compositeProtected(edit, 4, layer);
    const check = verifyProtected(out, 4, layer);
    expect(check).toEqual({ pixels: 20 * 14, changed: 0, identical: true });
    for (let p = 0; p < W * H; p++) {
      if (layer[p * 4 + 3] === 255) continue;
      expect([out[p * 4], out[p * 4 + 1], out[p * 4 + 2]]).toEqual([edit[p * 4], edit[p * 4 + 1], edit[p * 4 + 2]]);
    }
    expect(edit).not.toBe(out);
  });
  it("detects a single changed pixel inside the protected region", () => {
    const layer = layerWithBox(10, 8, 30, 22);
    const out = compositeProtected(noise(1, 4), 4, layer);
    out[(12 * W + 15) * 4 + 1] ^= 1;
    expect(verifyProtected(out, 4, layer)).toMatchObject({ changed: 1, identical: false });
  });
  it("reports an unprotected edit as changed, and a size mismatch as not verified", () => {
    const layer = layerWithBox(10, 8, 30, 22);
    expect(verifyProtected(noise(2, 4), 4, layer).identical).toBe(false);
    expect(verifyProtected(new Uint8Array(16), 4, layer)).toEqual({ pixels: 0, changed: 0, identical: false });
    expect(() => compositeProtected(new Uint8Array(16), 4, layer)).toThrow(/same size/);
  });
  it("survives PNG encoding: the stored file still verifies", async () => {
    const layer = layerWithBox(4, 4, 36, 26);
    const out = compositeProtected(noise(3, 4), 4, layer);
    const decoded = await rawOf(await png(out, 4));
    expect(verifyProtected(decoded, 4, layer).identical).toBe(true);
  });
});

describe("building layers", () => {
  it("product layer: colour from the original, alpha from the cut-out, limited to the box", async () => {
    const original = noise(9, 3);
    const cut = layerWithBox(5, 5, 35, 25, 1); // a cut-out whose colours differ from the original
    const { png: layerPng, opaque } = await productLayer(await png(original, 3), W, H, await png(cut, 4), { x: 0, y: 0, w: 0.5, h: 1 });
    expect(opaque).toBe(15 * 20);
    const layer = await rawOf(layerPng);
    const p = 10 * W + 10;
    expect([layer[p * 4], layer[p * 4 + 1], layer[p * 4 + 2], layer[p * 4 + 3]]).toEqual([original[p * 3], original[p * 3 + 1], original[p * 3 + 2], 255]);
    expect(layer[(10 * W + 30) * 4 + 3]).toBe(0);
    // The original itself verifies against its own product layer.
    expect(verifyProtected(original, 3, layer).identical).toBe(true);
  });
  it("logo layer: the logo file fitted inside its box, hard-edged", async () => {
    const logo = await sharp({ create: { width: 20, height: 10, channels: 4, background: { r: 200, g: 10, b: 10, alpha: 1 } } }).png().toBuffer();
    const { png: layerPng, opaque } = await logoLayer(logo, 200, 100, { x: 0.7, y: 0.8, w: 0.2, h: 0.1 });
    expect(opaque).toBe(20 * 10);
    const layer = await rawOf(layerPng);
    const inside = (85 * 200 + 150) * 4;
    expect([layer[inside], layer[inside + 1], layer[inside + 2], layer[inside + 3]]).toEqual([200, 10, 10, 255]);
    expect(layer[(10 * 200 + 10) * 4 + 3]).toBe(0);
  });
});

describe("change background: composite and light", () => {
  it("nudges the subject toward a warm, darker background within ±12 %", () => {
    const g = matchLightGains([128, 128, 128], [90, 60, 30]);
    expect(g[0]).toBeGreaterThan(g[2]);
    for (const c of g) { expect(c).toBeGreaterThanOrEqual(0.88); expect(c).toBeLessThanOrEqual(1.12); }
    expect(matchLightGains([100, 100, 100], [100, 100, 100])).toEqual([1, 1, 1]);
  });
  it("ignores transparent pixels in the mean and leaves alpha alone when applying gains", () => {
    const px = Uint8Array.from([100, 100, 100, 255, 0, 0, 0, 0]);
    expect(meanRgb(px, 4)).toEqual([100, 100, 100]);
    expect([...applyGains(px, [1.1, 1, 0.9])]).toEqual([110, 100, 90, 255, 0, 0, 0, 0]);
  });
  it("keeps the background where the cut-out is transparent and the subject where it is opaque", async () => {
    const subject = layerWithBox(10, 8, 30, 22, 4);
    const bg = await sharp({ create: { width: W, height: H, channels: 3, background: { r: 10, g: 200, b: 10 } } }).png().toBuffer();
    const out = await rawOf(await compositeOnBackground(await png(subject, 4), bg, W, H));
    expect([out[0], out[1], out[2]]).toEqual([10, 200, 10]);
    const p = (15 * W + 20) * 4;
    expect(Math.abs(out[p]! - subject[p]!)).toBeLessThanOrEqual(Math.ceil(subject[p]! * 0.12) + 1);
  });
});

describe("local steps", () => {
  it("text layers are set as real type: escaped, placed by fraction, brand font first", () => {
    const svg = textLayersSvg([{ id: "a", text: "Tom & <Co>", x: 0.5, y: 0.25, size: 0.1, color: "#ffffff", font: "Fraunces", weight: 700 }], 1000, 800);
    expect(svg).toContain('x="500"');
    expect(svg).toContain('font-size="80"');
    expect(svg).toContain('font-family="Fraunces, Helvetica, Arial, sans-serif"');
    expect(svg).toContain("Tom &amp; &lt;Co&gt;");
  });
  it("renders text onto the image without changing its size", async () => {
    const base = await sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer();
    const out = await renderTextLayers(base, [{ id: "a", text: "HELLO", x: 0.5, y: 0.5, size: 0.3, color: "#ffffff", font: "", weight: 700 }]);
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height]).toEqual([200, 100]);
    const stats = await sharp(out).stats();
    expect(stats.channels[0]!.max).toBeGreaterThan(200); // white type on black
  });
  it("box selection becomes a white-on-black mask at the image's size", () => {
    expect(boxMaskSvg({ x: 0.25, y: 0.5, w: 0.5, h: 0.25 }, 400, 200)).toContain('<rect x="100" y="100" width="200" height="50" fill="#fff"/>');
  });
  it("grade keeps the size, and toSize brings a model's output back to the source size", async () => {
    const base = await png(noise(2, 3), 3);
    const graded = await sharp(await applyGrade(base, [{ hex: "#c9a15d" }], 0.8)).metadata();
    expect([graded.width, graded.height]).toEqual([W, H]);
    const big = await sharp(base).resize(80, 60).png().toBuffer();
    const back = await sharp(await toSize(big, W, H)).metadata();
    expect([back.width, back.height]).toEqual([W, H]);
    expect(await toSize(base, W, H)).toBe(base);
  });
});
