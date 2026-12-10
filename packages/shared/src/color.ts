/** Colour utilities shared by palette extraction, taste aggregation and brand-match scoring. */
export type RGB = [number, number, number];
export type LAB = [number, number, number];

export function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "").trim();
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) throw new Error(`bad hex ${hex}`);
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

export function rgbToHex([r, g, b]: RGB): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function rgbToLab([r, g, b]: RGB): LAB {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const R = lin(r);
  const G = lin(g);
  const B = lin(b);
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

export function labToRgb([L, a, b]: LAB): RGB {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const inv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const x = inv(fx) * 0.95047;
  const y = inv(fy);
  const z = inv(fz) * 1.08883;
  const R = x * 3.2406 + y * -1.5372 + z * -0.4986;
  const G = x * -0.9689 + y * 1.8758 + z * 0.0415;
  const B = x * 0.0557 + y * -0.204 + z * 1.057;
  const g = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  return [g(R), g(G), g(B)].map((v) => Math.max(0, Math.min(255, v))) as RGB;
}

/** CIE76 ΔE — perceptual distance; ~2.3 is a just-noticeable difference. */
export function deltaE(a: LAB, b: LAB): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export function hexDeltaE(a: string, b: string): number {
  return deltaE(rgbToLab(hexToRgb(a)), rgbToLab(hexToRgb(b)));
}

export function rgbToHsl([r, g, b]: RGB): [number, number, number] {
  const R = r / 255;
  const G = g / 255;
  const B = b / 255;
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === R) h = (G - B) / d + (G < B ? 6 : 0);
  else if (max === G) h = (B - R) / d + 2;
  else h = (R - G) / d + 4;
  return [h * 60, s, l];
}

export const COLOR_FAMILIES = [
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
  "brown",
  "black",
  "white",
  "gray",
] as const;
export type ColorFamily = (typeof COLOR_FAMILIES)[number];

/** Map a colour to a coarse human colour family (used for the library colour filter). */
export function colorFamily(hex: string): ColorFamily {
  const [h, s, l] = rgbToHsl(hexToRgb(hex));
  if (l < 0.13) return "black";
  if (l > 0.92 && s < 0.5) return "white";
  if (s < 0.14) return l > 0.7 ? "white" : l < 0.25 ? "black" : "gray";
  if (h >= 15 && h < 45 && l < 0.45) return "brown";
  if (h < 12 || h >= 345) return l > 0.75 ? "pink" : "red";
  if (h < 42) return "orange";
  if (h < 68) return "yellow";
  if (h < 160) return "green";
  if (h < 195) return "teal";
  if (h < 255) return "blue";
  if (h < 290) return "purple";
  return "pink";
}

export interface PaletteSwatch {
  hex: string;
  proportion: number;
}

/**
 * Palette distance score in [0, 1]: 1 = every colour of `a` (weighted by
 * proportion) has a near-identical colour in `b`. Uses ΔE with a 60-unit
 * falloff.
 */
export function paletteSimilarity(a: PaletteSwatch[], b: { hex: string }[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const bl = b.map((s) => rgbToLab(hexToRgb(s.hex)));
  let total = 0;
  let weight = 0;
  for (const s of a) {
    const la = rgbToLab(hexToRgb(s.hex));
    const d = Math.min(...bl.map((x) => deltaE(la, x)));
    total += s.proportion * Math.max(0, 1 - d / 60);
    weight += s.proportion;
  }
  return weight > 0 ? total / weight : 0;
}

/** Readable text colour (black/white) for a background. */
export function contrastText(hex: string): "#000000" | "#ffffff" {
  const [r, g, b] = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.6 ? "#000000" : "#ffffff";
}
