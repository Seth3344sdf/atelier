/**
 * Pure prompt assembly + brand-match scoring (unit tested).
 */
import { paletteSimilarity, TASTE_RULES, type GenerationMode } from "@atelier/shared";
import { cosineSim } from "./aggregate";
import { translationForPrompt } from "./translate";

export interface TasteForPrompt {
  style_brief: string;
  negative_brief: string;
  palette: { hex: string; role: string; weight: number }[];
  composition: { rules?: string[] } | Record<string, unknown>;
  lighting: { rules?: string[] } | Record<string, unknown>;
  reference_asset_ids: string[];
  /** The six dimensions (lib/taste/dimensions.ts). Their colour, texture, emotion and typography rules join the prompt. */
  dimensions?: { color: { rules: string[] }; typography: { rules: string[] }; texture: { rules: string[] }; emotion: { rules: string[] } } | null;
  /** The profile translated for fashion, interiors, photography and graphic design (lib/taste/translate.ts). Used only when the prompt is clearly in one of them. */
  translations?: unknown;
}

export interface KitForPrompt {
  brand_name: string | null;
  do_list: string[];
  dont_list: string[];
  fonts?: { family: string; role?: string }[];
}

export interface AssembledPrompt {
  finalPrompt: string;
  negativePrompt: string;
  sections: { label: string; text: string }[];
}

const MODE_LEAD: Record<GenerationMode, string> = {
  generate: "Create an original, on-brand image",
  references: "Create an original, on-brand image using the attached images as visual references",
  variation: "Create a variation of the first attached image, keeping its subject and layout but exploring fresh styling",
  edit: "Edit the first attached image as instructed, keeping everything else unchanged",
  inpaint: "Repaint only the masked region",
  expand: "Extend the scene beyond its borders seamlessly",
  remove_bg: "Remove the background",
  upscale: "Upscale",
};

function rules(x: TasteForPrompt["composition"]): string[] {
  const r = (x as { rules?: unknown }).rules;
  return Array.isArray(r) ? r.filter((s): s is string => typeof s === "string") : [];
}

/**
 * user prompt + taste style_brief + palette hex codes + composition & lighting
 * rules + negative_brief + brand kit do's and don'ts.
 */
export function assemblePrompt(opts: {
  userPrompt: string;
  mode: GenerationMode;
  taste: TasteForPrompt | null;
  kit: KitForPrompt;
  size?: { label: string; width: number; height: number };
  useTaste?: boolean;
}): AssembledPrompt {
  const sections: { label: string; text: string }[] = [];
  const user = opts.userPrompt.trim();
  sections.push({ label: "Task", text: `${MODE_LEAD[opts.mode]}${opts.kit.brand_name ? ` for ${opts.kit.brand_name}` : ""}: ${user || "(no additional instruction)"}` });
  // Describe the frame, not the platform: a model told "Instagram post" tends to draw the app's
  // interface (avatar, name, likes) into the picture.
  if (opts.size) {
    const { width: w, height: h } = opts.size;
    const shape = w === h ? "square" : w > h ? "landscape" : "portrait";
    sections.push({ label: "Format", text: `one full-bleed ${shape} image, ${w}×${h}px; keep key content away from the edges. Show only the image itself: no app interface, phone or screen frame, profile name, likes or caption.` });
  }
  // Brand names and words from reference titles otherwise end up printed on products.
  sections.push({ label: "Lettering", text: "add no words, letters, logos or brand names unless the task asks for them." });
  const t = opts.useTaste === false ? null : opts.taste;
  if (t) {
    if (t.style_brief) sections.push({ label: "Brand style", text: t.style_brief.trim() });
    if (t.palette.length) {
      const byRole = (role: string) => t.palette.filter((p) => p.role === role).map((p) => p.hex.toUpperCase());
      const parts = [
        byRole("primary").length && `primary ${byRole("primary").join(", ")}`,
        byRole("secondary").length && `secondary ${byRole("secondary").join(", ")}`,
        byRole("accent").length && `accent ${byRole("accent").join(", ")}`,
        byRole("neutral").length && `neutrals ${byRole("neutral").join(", ")}`,
      ].filter(Boolean);
      sections.push({ label: "Palette", text: `Use the brand palette: ${parts.join("; ")}.` });
    }
    const comp = rules(t.composition);
    if (comp.length) sections.push({ label: "Composition", text: comp.join("; ") + "." });
    const light = rules(t.lighting);
    if (light.length) sections.push({ label: "Lighting", text: light.join("; ") + "." });
    // Rules people can read, edit and lock on the Brand page. Lighting and composition are above already.
    const d = t.dimensions;
    if (d) {
      const take = (xs: string[]) => xs.slice(0, 4).join("; ");
      if (d.color.rules.length) sections.push({ label: "Colour", text: take(d.color.rules) + "." });
      if (d.texture.rules.length) sections.push({ label: "Materials and finish", text: take(d.texture.rules) + "." });
      if (d.emotion.rules.length) sections.push({ label: "Feeling", text: take(d.emotion.rules) + "." });
    }
    const field = translationForPrompt(user, t.translations);
    if (field) sections.push({ label: field.label, text: field.text });
  }
  if (opts.kit.do_list.length) sections.push({ label: "Always", text: opts.kit.do_list.join("; ") + "." });
  const typeRules = t?.dimensions?.typography.rules.slice(0, 3) ?? [];
  if (opts.kit.fonts?.length) sections.push({ label: "Typography", text: `If any text appears, set it in ${opts.kit.fonts.map((f) => f.family).join(" / ")} style lettering, minimal and legible.` });
  else if (typeRules.length) sections.push({ label: "Typography", text: `If any text appears: ${typeRules.join("; ")}.` });
  const negatives = [
    ...(t?.negative_brief ? t.negative_brief.split(/,\s*/) : []),
    ...opts.kit.dont_list,
  ]
    .map((s) => s.trim())
    .filter(Boolean);
  const negativePrompt = [...new Set(negatives.map((n) => n.toLowerCase()))].join(", ");
  if (negativePrompt) sections.push({ label: "Avoid", text: negativePrompt });
  return {
    sections,
    finalPrompt: sections.filter((s) => s.label !== "Avoid").map((s) => `${s.label}: ${s.text}`).join("\n"),
    negativePrompt,
  };
}

/** User-selected references first, then top taste references; deduped; max 10. */
export function pickReferences(userSelected: string[], tasteRefs: string[], max = 10): string[] {
  return [...new Set([...userSelected, ...tasteRefs])].slice(0, max);
}

export interface BrandMatch {
  score: number;
  embeddingScore: number | null;
  paletteScore: number;
  flagged: boolean;
}

/**
 * Brand match = 0.6 × embedding similarity to the taste centroid (rescaled so
 * cos 0.5→0, 0.9→1) + 0.4 × palette closeness (ΔE-based). Without an
 * embedding/centroid, palette alone decides.
 */
export function brandMatch(
  output: { embedding: number[] | null; palette: { hex: string; proportion: number }[] },
  taste: { centroid: number[] | null; palette: { hex: string }[] },
  threshold: number = TASTE_RULES.brandMatchThreshold,
): BrandMatch {
  const paletteScore = paletteSimilarity(output.palette, taste.palette);
  let embeddingScore: number | null = null;
  if (output.embedding && taste.centroid) {
    const cos = cosineSim(output.embedding, taste.centroid);
    embeddingScore = Math.max(0, Math.min(1, (cos - 0.5) / 0.4));
  }
  const score = embeddingScore === null ? paletteScore : 0.6 * embeddingScore + 0.4 * paletteScore;
  const rounded = Math.round(score * 1000) / 1000;
  return { score: rounded, embeddingScore, paletteScore: Math.round(paletteScore * 1000) / 1000, flagged: rounded < threshold };
}
