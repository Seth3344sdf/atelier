/**
 * What the taste features can measure about one image. Pure, safe on the client.
 *
 *   TasteImage            the image as the taste code sees it (palette, embedding, analysis, corrections)
 *   paletteStats(p)       warmth, brightness, saturation and contrast measured from the palette
 *   imageTerms(image)     the words that describe it (mood, subjects, style, light, composition)
 *   deriveAttributes(...) the readable attributes with a confidence each (lib/taste/attributes.ts stores them)
 *   applyCorrections(...) an image with people's corrections applied on top of the model's reading
 */
import { hexToRgb, rgbToLab } from "@atelier/shared";
import { tokens } from "./text";

export interface ImageAnalysis {
  mood?: string[];
  subjects?: string[];
  style_keywords?: string[];
  lighting?: string;
  composition?: string;
  typography_observed?: string | null;
  background?: string;
  tags?: string[];
  caption?: string;
}

export interface TasteImage {
  id: string;
  palette: { hex: string; proportion: number }[] | null;
  embedding: number[] | null;
  analysis: ImageAnalysis | null;
  tags?: string[];
  brand_match?: number | null;
  caption?: string | null;
}

export interface PaletteStats {
  /** -1 (cool) to 1 (warm). */
  warmth: number;
  /** 0 (dark) to 1 (light). */
  brightness: number;
  /** 0 (grey) to 1 (vivid). */
  saturation: number;
  /** 0 (flat) to 1 (black against white). */
  contrast: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Measured from the palette swatches, weighted by how much of the image each covers. Null without a palette. */
export function paletteStats(palette: { hex: string; proportion?: number; weight?: number }[] | null | undefined): PaletteStats | null {
  if (!palette || palette.length === 0) return null;
  let W = 0, L = 0, warm = 0, chroma = 0;
  const ls: { l: number; w: number }[] = [];
  for (const s of palette) {
    if (!/^#[0-9a-fA-F]{6}$/.test(s.hex)) continue;
    const w = Math.max(0.0001, s.proportion ?? s.weight ?? 1);
    const [l, a, b] = rgbToLab(hexToRgb(s.hex));
    W += w;
    L += l * w;
    warm += (0.4 * a + 0.6 * b) * w;
    chroma += Math.hypot(a, b) * w;
    ls.push({ l, w });
  }
  if (W === 0) return null;
  const mean = L / W;
  const spread = Math.sqrt(ls.reduce((acc, x) => acc + x.w * (x.l - mean) ** 2, 0) / W);
  return {
    warmth: r3(clamp(warm / W / 35, -1, 1)),
    brightness: r3(clamp(mean / 100, 0, 1)),
    saturation: r3(clamp(chroma / W / 70, 0, 1)),
    contrast: r3(clamp(spread / 40, 0, 1)),
  };
}

/** Every word that describes the image, de-duplicated. Multi-word terms are kept whole and also split. */
export function imageTerms(image: Pick<TasteImage, "analysis" | "tags">): string[] {
  const a = image.analysis;
  const out = new Set<string>();
  const whole = [...(a?.mood ?? []), ...(a?.subjects ?? []), ...(a?.style_keywords ?? []), ...(image.tags ?? []), ...(a?.tags ?? [])];
  for (const t of whole) {
    const clean = t.trim().toLowerCase();
    if (clean.length >= 3 && clean.length <= 40) out.add(clean);
    for (const w of tokens(t)) out.add(w);
  }
  for (const text of [a?.lighting, a?.composition, a?.background]) for (const w of tokens(text)) out.add(w);
  return [...out];
}

export const ATTRIBUTE_KEYS = ["lighting", "composition", "mood", "texture", "subject", "typography", "warmth", "brightness", "saturation", "contrast"] as const;
export type AttributeKey = (typeof ATTRIBUTE_KEYS)[number];
export const ATTRIBUTE_LABEL: Record<AttributeKey, string> = {
  lighting: "Lighting", composition: "Composition", mood: "Mood", texture: "Texture and finish", subject: "Subject", typography: "Lettering",
  warmth: "Colour temperature", brightness: "Brightness", saturation: "Saturation", contrast: "Contrast",
};
/** Measured attributes are chosen from a fixed list; the rest are free text. */
export const ATTRIBUTE_OPTIONS: Partial<Record<AttributeKey, string[]>> = {
  warmth: ["cool", "neutral", "warm"],
  brightness: ["dark", "mid", "bright"],
  saturation: ["muted", "moderate", "saturated"],
  contrast: ["low", "medium", "high"],
};

export interface DerivedAttribute {
  key: AttributeKey;
  value: string;
  confidence: number;
  model_version: string;
}

const TEXTURE = /(grain|matte|gloss|satin|linen|paper|metal|foil|chrome|glass|wood|stone|marble|concrete|ceramic|velvet|silk|leather|film|textured|rough|smooth|polished|brushed|plaster|wool|cotton|lacquer|patina|weathered|embossed|holographic)/i;
const band = (n: number, lo: number, hi: number, names: [string, string, string]) => (n < lo ? names[0] : n > hi ? names[2] : names[1]);

/**
 * The readable attributes of one image. Confidence says where the reading came from, not how
 * good the image is: measured from pixels 0.9; read by Claude 0.75; guessed by the local
 * analyser (no vision model) 0.4.
 */
export function deriveAttributes(image: Pick<TasteImage, "palette" | "analysis" | "tags">, analyzeModel: string | null | undefined): DerivedAttribute[] {
  const out: DerivedAttribute[] = [];
  const model = analyzeModel?.trim() || "unknown";
  const read = model === "local" || model === "unknown" ? 0.4 : 0.75;
  const a = image.analysis;
  const push = (key: AttributeKey, value: string | undefined | null, confidence: number, mv: string) => {
    const v = value?.trim();
    if (v && !/^(none|n\/a|unknown)$/i.test(v)) out.push({ key, value: v.slice(0, 240), confidence, model_version: mv });
  };
  push("lighting", a?.lighting, read, model);
  push("composition", a?.composition, read, model);
  push("mood", a?.mood?.slice(0, 4).join(", "), read, model);
  push("subject", a?.subjects?.slice(0, 4).join(", "), read, model);
  push("texture", [...(a?.style_keywords ?? []), a?.background ?? ""].filter((k) => TEXTURE.test(k)).slice(0, 3).join(", "), read, model);
  push("typography", a?.typography_observed, read, model);
  const s = paletteStats(image.palette);
  if (s) {
    push("warmth", band(s.warmth, -0.12, 0.12, ["cool", "neutral", "warm"]), 0.9, "palette-lab-1");
    push("brightness", band(s.brightness, 0.35, 0.65, ["dark", "mid", "bright"]), 0.9, "palette-lab-1");
    push("saturation", band(s.saturation, 0.2, 0.5, ["muted", "moderate", "saturated"]), 0.9, "palette-lab-1");
    push("contrast", band(s.contrast, 0.25, 0.55, ["low", "medium", "high"]), 0.9, "palette-lab-1");
  }
  return out;
}

/** Corrected values replace the model's reading; the measured palette bands become fixed numbers. */
export interface AttributeOverrides {
  text: Partial<Record<AttributeKey, string>>;
}

const BAND_VALUE: Record<string, number> = { cool: -0.5, neutral: 0, warm: 0.5, dark: 0.2, mid: 0.5, bright: 0.8, muted: 0.1, moderate: 0.35, saturated: 0.7, low: 0.1, medium: 0.4, high: 0.75 };

export function applyCorrections<T extends TasteImage>(image: T, corrections: Partial<Record<AttributeKey, string>> | null | undefined): T & { stats_override?: Partial<PaletteStats> } {
  if (!corrections || Object.keys(corrections).length === 0) return image;
  const a: ImageAnalysis = { ...(image.analysis ?? {}) };
  const list = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);
  if (corrections.lighting) a.lighting = corrections.lighting;
  if (corrections.composition) a.composition = corrections.composition;
  if (corrections.mood) a.mood = list(corrections.mood);
  if (corrections.subject) a.subjects = list(corrections.subject);
  if (corrections.texture) a.style_keywords = [...new Set([...(a.style_keywords ?? []).filter((k) => !TEXTURE.test(k)), ...list(corrections.texture)])];
  if (corrections.typography) a.typography_observed = corrections.typography;
  const stats: Partial<PaletteStats> = {};
  for (const k of ["warmth", "brightness", "saturation", "contrast"] as const) {
    const v = corrections[k];
    if (v && v in BAND_VALUE) stats[k] = BAND_VALUE[v]!;
  }
  return { ...image, analysis: a, ...(Object.keys(stats).length ? { stats_override: stats } : {}) };
}

/** Palette stats with any corrected bands applied. */
export function statsOf(image: TasteImage & { stats_override?: Partial<PaletteStats> }): PaletteStats | null {
  const s = paletteStats(image.palette);
  if (!image.stats_override) return s;
  return { warmth: 0, brightness: 0.5, saturation: 0.3, contrast: 0.3, ...(s ?? {}), ...image.stats_override };
}
