/**
 * "Translate this taste": the same profile expressed for four fields. Pure parts only (safe on
 * the client); the Claude call lives in lib/taste/insights.ts.
 *
 *   CATEGORIES                   fashion, interiors, photography, graphic design
 *   translateLocal(taste)        the local fallback: the profile's own rules re-addressed to each
 *                                field. It rearranges what is already known and says so; it does
 *                                not invent field-specific advice.
 *   categoryForPrompt(prompt)    which field a prompt is clearly about, or null
 *   translationForPrompt(...)    the lines to add to a generation prompt, or null
 */
import { z } from "zod";
import type { TastePaletteEntry } from "@atelier/shared";
import type { TasteDimensions } from "./model";
import { sentenceList } from "./text";

export const CATEGORIES = ["fashion", "interiors", "photography", "graphic_design"] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = { fashion: "Fashion", interiors: "Interiors", photography: "Photography", graphic_design: "Graphic design" };

const ruleList = z.array(z.string().trim().min(3).max(220)).max(6);
export const translationSchema = z.object({
  summary: z.string().max(300).default(""),
  rules: ruleList,
});
export const translationsSchema = z.object({
  fashion: translationSchema, interiors: translationSchema, photography: translationSchema, graphic_design: translationSchema,
  source: z.enum(["claude", "local"]),
  /** The version of the profile these were written from. */
  profile_version: z.number().int(),
  model: z.string().max(80).nullable().default(null),
  built_at: z.string(),
});
export type Translation = z.infer<typeof translationSchema>;
export type Translations = z.infer<typeof translationsSchema>;

export function parseTranslations(raw: unknown): Translations | null {
  const p = translationsSchema.safeParse(raw);
  return p.success ? p.data : null;
}

export interface TranslatableTaste {
  palette: TastePaletteEntry[];
  dimensions: TasteDimensions | null;
  mood: { term: string }[];
}

const lower = (s: string) => s.replace(/[.;]\s*$/, "").replace(/^./, (c) => c.toLowerCase());

/** Which of the profile's rules matter to each field, and how to address them. */
export function translateLocal(t: TranslatableTaste): Record<Category, Translation> {
  const d = t.dimensions;
  const hexes = (role: string) => t.palette.filter((p) => p.role === role).map((p) => p.hex.toUpperCase());
  const lead = [...hexes("primary"), ...hexes("secondary")].slice(0, 3);
  const accent = hexes("accent").slice(0, 2);
  const mood = t.mood.slice(0, 3).map((m) => m.term);
  const take = (k: "color" | "lighting" | "composition" | "typography" | "texture" | "emotion", max: number) => (d?.[k].rules ?? []).slice(0, max);
  const feel = mood.length ? `Should feel ${sentenceList(mood)}` : "";
  const clean = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter((x) => x.length >= 3))].slice(0, 6).map((x) => x.slice(0, 220));
  return {
    fashion: {
      summary: "The profile's colour, finish and feeling rules, addressed to clothing.",
      rules: clean([
        lead.length ? `Build looks around ${sentenceList(lead)}${accent.length ? `, with ${sentenceList(accent)} for one accent piece` : ""}` : "",
        ...take("texture", 2).map((r) => `Fabrics and finishes: ${lower(r)}`),
        ...take("color", 1).map((r) => `Colour: ${lower(r)}`),
        feel ? `${feel} in cut and styling` : "",
        ...take("lighting", 1).map((r) => `Shoot it as the profile lights everything: ${lower(r)}`),
      ]),
    },
    interiors: {
      summary: "The profile's colour, material and light rules, addressed to rooms.",
      rules: clean([
        lead.length ? `Walls and large surfaces in ${sentenceList(lead)}${accent.length ? `; ${sentenceList(accent)} only in small objects` : ""}` : "",
        ...take("texture", 2).map((r) => `Materials: ${lower(r)}`),
        ...take("lighting", 2).map((r) => `Light the room the same way: ${lower(r)}`),
        ...take("composition", 1).map((r) => `Arrange furniture as the profile composes a frame: ${lower(r)}`),
        feel ? `${feel} to be in` : "",
      ]),
    },
    photography: {
      summary: "The profile's light and composition rules, addressed to the camera.",
      rules: clean([
        ...take("lighting", 2).map((r) => `Light: ${lower(r)}`),
        ...take("composition", 2).map((r) => `Frame: ${lower(r)}`),
        ...take("color", 1).map((r) => `Grade: ${lower(r)}`),
        ...take("texture", 1).map((r) => `Surface: ${lower(r)}`),
        feel,
      ]),
    },
    graphic_design: {
      summary: "The profile's type, colour and layout rules, addressed to the page.",
      rules: clean([
        ...take("typography", 2).map((r) => `Type: ${lower(r)}`),
        lead.length ? `Set the page in ${sentenceList(lead)}${accent.length ? `; keep ${sentenceList(accent)} for one element` : ""}` : "",
        ...take("composition", 2).map((r) => `Layout: ${lower(r)}`),
        ...take("color", 1).map((r) => `Colour: ${lower(r)}`),
        feel,
      ]),
    },
  };
}

const WORDS: Record<Category, RegExp> = {
  fashion: /\b(fashion|outfit|garment|dress|coat|jacket|knitwear|runway|lookbook|apparel|clothing|collection|couture|sneakers?|handbag|wardrobe)\b/i,
  interiors: /\b(interior|interiors|living room|bedroom|kitchen|bathroom|sofa|furniture|apartment|hallway|home office|dining room|room design|decor)\b/i,
  graphic_design: /\b(poster|logo|typograph\w*|layout|brochure|packaging design|magazine cover|editorial spread|book cover|flyer|infographic|wordmark|brand identity|business card)\b/i,
  photography: /\b(photograph\w*|photo shoot|photoshoot|portrait|still life|headshot|landscape photo|macro shot|35mm|50mm|85mm|studio shot|product shot)\b/i,
};

/** The field a prompt is clearly about. Null when none or more than one matches: an unclear prompt gets no translation. */
export function categoryForPrompt(prompt: string): Category | null {
  const hits = CATEGORIES.filter((c) => WORDS[c].test(prompt));
  return hits.length === 1 ? hits[0]! : null;
}

/** The lines a generation prompt gets when it is clearly in one field and the profile has been translated. */
export function translationForPrompt(prompt: string, translations: unknown): { category: Category; label: string; text: string } | null {
  const cat = categoryForPrompt(prompt);
  const t = parseTranslations(translations);
  if (!cat || !t || t[cat].rules.length === 0) return null;
  return { category: cat, label: `For ${CATEGORY_LABEL[cat].toLowerCase()}`, text: `${t[cat].rules.slice(0, 4).join("; ")}.` };
}
