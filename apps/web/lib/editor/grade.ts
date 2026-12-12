/**
 * Colour grade toward a taste palette. Pure maths, no AI call and no credit; the same code runs in
 * the browser for the instant preview and on the server for the saved version
 * (tests/unit/editor-grade.test.ts).
 *
 * In CIELAB, lightness (L) is left exactly as it is and only the colour (a, b) moves: shadows are
 * pulled toward the palette's dark colours, highlights toward its light colours and mid-tones
 * toward its weighted mean. `strength` 0 returns the input unchanged; at 1 the colour is pulled
 * `MAX_PULL` of the way, so the picture keeps its own colours and never turns into a flat tint.
 */
import { hexToRgb, labToRgb, rgbToLab } from "@atelier/shared";

export const MAX_PULL = 0.5;

export interface GradeTargets {
  shadow: [number, number];
  mid: [number, number];
  highlight: [number, number];
}

export interface GradeSwatch {
  hex: string;
  /** Share of the palette; `weight` (taste palettes) or `proportion` (image palettes). */
  weight?: number;
  proportion?: number;
}

/** The three colour targets of a palette. Null when the palette has no usable colour. */
export function gradeTargets(palette: GradeSwatch[]): GradeTargets | null {
  const labs = palette
    .filter((p) => /^#[0-9a-fA-F]{6}$/.test(p.hex))
    .map((p) => ({ lab: rgbToLab(hexToRgb(p.hex)), w: Math.max(0.01, p.weight ?? p.proportion ?? 1) }))
    .sort((x, y) => x.lab[0] - y.lab[0]);
  if (labs.length === 0) return null;
  const mean = (xs: typeof labs): [number, number] => {
    const w = xs.reduce((n, x) => n + x.w, 0);
    return [xs.reduce((n, x) => n + x.lab[1] * x.w, 0) / w, xs.reduce((n, x) => n + x.lab[2] * x.w, 0) / w];
  };
  const third = Math.max(1, Math.ceil(labs.length / 3));
  return { shadow: mean(labs.slice(0, third)), mid: mean(labs), highlight: mean(labs.slice(-third)) };
}

const lerp = (a: number, b: number, t: number) => a * (1 - t) + b * t;

/** The colour a pixel of lightness L (0 to 100) is pulled toward. */
export function tintAt(L: number, t: GradeTargets): [number, number] {
  const x = Math.max(0, Math.min(1, L / 100));
  return x < 0.5
    ? [lerp(t.shadow[0], t.mid[0], x * 2), lerp(t.shadow[1], t.mid[1], x * 2)]
    : [lerp(t.mid[0], t.highlight[0], (x - 0.5) * 2), lerp(t.mid[1], t.highlight[1], (x - 0.5) * 2)];
}

export function gradeColor(rgb: [number, number, number], targets: GradeTargets, strength: number): [number, number, number] {
  const s = Math.max(0, Math.min(1, strength)) * MAX_PULL;
  if (s === 0) return rgb;
  const [L, a, b] = rgbToLab(rgb);
  const [ta, tb] = tintAt(L, targets);
  const out = labToRgb([L, lerp(a, ta, s), lerp(b, tb, s)]);
  return [clamp(out[0]), clamp(out[1]), clamp(out[2])];
}
const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

/**
 * Grade a raw pixel buffer (3 or 4 channels; alpha is copied). Returns a new buffer of the same
 * length. Colours are graded through a 32-step cache per channel pair to keep large images fast;
 * the cache is exact for the colours it has seen, so the result does not depend on pixel order.
 */
export function gradePixels<T extends Uint8Array | Uint8ClampedArray>(data: T, channels: 3 | 4, palette: GradeSwatch[], strength: number): T {
  const out = data.slice() as T;
  const targets = gradeTargets(palette);
  if (!targets || strength <= 0) return out;
  const cache = new Map<number, [number, number, number]>();
  for (let i = 0; i + channels <= data.length; i += channels) {
    const key = (data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!;
    let c = cache.get(key);
    if (!c) {
      c = gradeColor([data[i]!, data[i + 1]!, data[i + 2]!], targets, strength);
      if (cache.size < 400_000) cache.set(key, c);
    }
    out[i] = c[0];
    out[i + 1] = c[1];
    out[i + 2] = c[2];
  }
  return out;
}

/** Mean distance in the a/b plane between a buffer's pixels and the palette's mean colour (for tests and the "how far" readout). */
export function meanColourDistance(data: Uint8Array | Uint8ClampedArray, channels: 3 | 4, palette: GradeSwatch[]): number {
  const t = gradeTargets(palette);
  if (!t) return 0;
  let sum = 0, n = 0;
  for (let i = 0; i + channels <= data.length; i += channels) {
    const [, a, b] = rgbToLab([data[i]!, data[i + 1]!, data[i + 2]!]);
    sum += Math.hypot(a - t.mid[0], b - t.mid[1]);
    n++;
  }
  return n ? sum / n : 0;
}
