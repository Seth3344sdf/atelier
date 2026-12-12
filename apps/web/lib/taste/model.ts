/**
 * Taste core: the shared vocabulary (types and zod schemas). No I/O, safe to import from client
 * components and from other tasks' code.
 *
 *   TasteTrack        a taste profile a workspace keeps (brand | personal | professional | client)
 *   TasteDimensions   the six readable dimensions of a profile version, each with a summary and rules
 *   TasteLocks        what a rebuild may not change (whole dimensions, single rules, palette colours)
 *   SignalKind        every kind of evidence in the taste_signals ledger
 *   RegionBox         a box on an image as fractions of its width and height
 */
import { z } from "zod";

export const TRACK_KINDS = ["brand", "personal", "professional", "client"] as const;
export type TrackKind = (typeof TRACK_KINDS)[number];

export const TRACK_KIND_LABEL: Record<TrackKind, string> = {
  brand: "Brand",
  personal: "Personal",
  professional: "Professional",
  client: "Client",
};

export const DIMENSIONS = ["color", "lighting", "composition", "typography", "texture", "emotion"] as const;
export type DimensionKey = (typeof DIMENSIONS)[number];

export const DIMENSION_LABEL: Record<DimensionKey, string> = {
  color: "Colour",
  lighting: "Lighting",
  composition: "Composition",
  typography: "Typography",
  texture: "Texture",
  emotion: "Emotion",
};

/** The most rules one dimension holds, and the longest a rule may be. */
export const MAX_RULES = 10;
export const MAX_RULE_LENGTH = 240;

const rule = z.string().trim().min(3).max(MAX_RULE_LENGTH);
export const dimensionSchema = z.object({
  summary: z.string().max(400).default(""),
  rules: z.array(rule).max(MAX_RULES).default([]),
});
export type Dimension = z.infer<typeof dimensionSchema>;

/** How the brand uses type: filled from images with lettering and the brand kit fonts. */
export const typographyDetailSchema = z.object({
  classification: z.string().max(120).nullable(),
  weight: z.string().max(120).nullable(),
  letter_case: z.string().max(120).nullable(),
  pairing: z.string().max(200).nullable(),
  placement: z.string().max(240).nullable(),
});
export type TypographyDetail = z.infer<typeof typographyDetailSchema>;

export const tasteDimensionsSchema = z.object({
  color: dimensionSchema,
  lighting: dimensionSchema,
  composition: dimensionSchema,
  typography: dimensionSchema.extend({ detail: typographyDetailSchema.optional() }),
  texture: dimensionSchema,
  emotion: dimensionSchema,
  /** Who wrote them: Claude from the images, or the local rules from image analysis and the brand kit. */
  source: z.enum(["claude", "local"]).default("local"),
  built_at: z.string().optional(),
});
export type TasteDimensions = z.infer<typeof tasteDimensionsSchema>;

export const tasteLocksSchema = z.object({
  dimensions: z.array(z.enum(DIMENSIONS)).max(DIMENSIONS.length).default([]),
  rules: z.array(z.object({ dimension: z.enum(DIMENSIONS), text: z.string().min(1).max(MAX_RULE_LENGTH) })).max(60).default([]),
  colors: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(16).default([]),
});
export type TasteLocks = z.infer<typeof tasteLocksSchema>;
export const NO_LOCKS: TasteLocks = { dimensions: [], rules: [], colors: [] };

export const SIGNAL_KINDS = [
  "save", "upload", "approve", "reject", "favourite", "edit_accept", "export",
  "quiz_pick", "quiz_reject", "duel_win", "duel_loss", "region_like", "region_dislike",
  // Added with the configurable weight table: an explicit "not for me" on any image, and three
  // things the app only notices (lingering on an image, seeing it, scrolling past it).
  "dislike", "engage", "view", "skip",
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];

/** What about a region someone likes or dislikes. `type` is typography. */
export const REGION_ASPECTS = ["colour", "light", "composition", "texture", "mood", "type"] as const;
export type RegionAspect = (typeof REGION_ASPECTS)[number];

/** Which dimension a region aspect informs. */
export const ASPECT_DIMENSION: Record<RegionAspect, DimensionKey> = {
  colour: "color",
  light: "lighting",
  composition: "composition",
  texture: "texture",
  mood: "emotion",
  type: "typography",
};

const fraction = z.number().min(0).max(1);
export const regionBoxSchema = z
  .object({ x: fraction, y: fraction, w: fraction, h: fraction })
  .refine((b) => b.w >= 0.02 && b.h >= 0.02, "The box is too small")
  .refine((b) => b.x + b.w <= 1.0001 && b.y + b.h <= 1.0001, "The box is outside the image");
export type RegionBox = z.infer<typeof regionBoxSchema>;

export interface TasteTrack {
  id: string;
  workspace_id: string;
  kind: TrackKind;
  name: string;
  owner_user_id: string | null;
  is_default: boolean;
  locks: TasteLocks;
  learning_paused: boolean;
  created_at: string | Date;
  /** Per-profile settings (lib/taste/settings.ts): weight overrides, experimentation, drift and conflict decisions. */
  settings?: unknown;
  /** The profile expressed for fashion, interiors, photography and graphic design (lib/taste/translate.ts). */
  translations?: unknown;
  /** Where a blended profile came from (lib/taste/blend.ts); null for every other profile. */
  blend?: unknown;
}

/** Locks as stored may be partial or malformed (hand-edited, older rows): always read them through this. */
export function parseLocks(raw: unknown): TasteLocks {
  const p = tasteLocksSchema.safeParse(raw ?? {});
  return p.success ? { ...p.data, colors: p.data.colors.map((c) => c.toLowerCase()) } : { ...NO_LOCKS };
}

export function parseDimensions(raw: unknown): TasteDimensions | null {
  if (!raw) return null;
  const p = tasteDimensionsSchema.safeParse(raw);
  return p.success ? p.data : null;
}
