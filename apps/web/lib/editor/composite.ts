/**
 * Pixel helpers for "Change background" and text layers. Pure (tests/unit/editor-protect.test.ts).
 *
 *   meanRgb(rgba)                 mean colour of the pixels that are at least half opaque
 *   matchLightGains(subject, bg)  per-channel gains that nudge a cut-out toward the light of its new background
 *   applyGains(rgba, gains)       apply them (alpha untouched)
 *   textLayersSvg(layers, w, h)   the SVG that sets text layers in real type
 *   boxMaskSvg(box, w, h)         a white rectangle on black: the inpaint mask for a box selection
 */
import type { Box, TextLayer } from "./ops";

export type Rgb = [number, number, number];

export function meanRgb(data: Uint8Array, channels: 3 | 4): Rgb | null {
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i + channels <= data.length; i += channels) {
    if (channels === 4 && data[i + 3]! < 128) continue;
    r += data[i]!; g += data[i + 1]!; b += data[i + 2]!; n++;
  }
  return n ? [r / n, g / n, b / n] : null;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lum = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/**
 * A gentle match: 30 % of the colour cast and 15 % of the brightness difference, each gain kept
 * within ±12 %, so the subject sits in the new light without its own colours being repainted.
 */
export function matchLightGains(subject: Rgb, background: Rgb): Rgb {
  const sl = Math.max(1, lum(subject)), bl = Math.max(1, lum(background));
  const bright = 1 + 0.15 * (clamp(bl / sl, 0.6, 1.4) - 1);
  return [0, 1, 2].map((c) => {
    const cast = (Math.max(1, background[c]!) / bl) / (Math.max(1, subject[c]!) / sl);
    return clamp((1 + 0.3 * (clamp(cast, 0.5, 2) - 1)) * bright, 0.88, 1.12);
  }) as Rgb;
}

export function applyGains<T extends Uint8Array>(rgba: T, gains: Rgb): T {
  const out = rgba.slice() as T;
  for (let i = 0; i + 4 <= rgba.length; i += 4) {
    out[i] = clamp(Math.round(rgba[i]! * gains[0]), 0, 255);
    out[i + 1] = clamp(Math.round(rgba[i + 1]! * gains[1]), 0, 255);
    out[i + 2] = clamp(Math.round(rgba[i + 2]! * gains[2]), 0, 255);
  }
  return out;
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Fallbacks after the brand font, so a font the server does not have still sets as clean type. */
export const FONT_FALLBACK = "Helvetica, Arial, sans-serif";

export function textLayersSvg(layers: TextLayer[], w: number, h: number): string {
  const lines = layers.map((l) => {
    const size = Math.round(l.size * h);
    const family = l.font ? `${xml(l.font)}, ${FONT_FALLBACK}` : FONT_FALLBACK;
    // Baseline sits 0.35 em below the centre, which centres cap-height text on the point.
    return `<text x="${Math.round(l.x * w)}" y="${Math.round(l.y * h + size * 0.35)}" text-anchor="middle" font-family="${family}" font-size="${size}" font-weight="${l.weight}" fill="${l.color}">${xml(l.text)}</text>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${lines.join("")}</svg>`;
}

export function boxMaskSvg(box: Box, w: number, h: number): string {
  const x = Math.round(box.x * w), y = Math.round(box.y * h);
  const bw = Math.min(w - x, Math.round(box.w * w)), bh = Math.min(h - y, Math.round(box.h * h));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#000"/><rect x="${x}" y="${y}" width="${bw}" height="${bh}" fill="#fff"/></svg>`;
}
