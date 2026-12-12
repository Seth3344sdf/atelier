import { z } from "zod";
import { SIZE_PRESETS, CHANNEL_IDS, type ChannelId } from "./sizes";

export const uuid = z.string().uuid();
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "hex colour like #aabbcc");

export const ASSET_ORIGINS = [
  "extension",
  "upload",
  "zip_import",
  "drive",
  "dropbox",
  "arena",
  "stock_openverse",
  "stock_unsplash",
  "generated",
  "edited",
  "template",
] as const;
export type AssetOrigin = (typeof ASSET_ORIGINS)[number];

export const LICENSES = ["owned", "third_party_saved", "cc0", "cc_by", "unsplash", "generated"] as const;
export type License = (typeof LICENSES)[number];

/** Licences that may ever be used for training (and only with allow_ai_training = true). */
export const TRAINABLE_LICENSES: readonly License[] = ["owned", "generated"];

export const ALLOWED_IMAGE_MIME = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
] as const;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_ZIP_BYTES = 500 * 1024 * 1024;

export const boxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});

/** Strict JSON the vision LLM must return per asset. */
export const assetAnalysisSchema = z.object({
  caption: z.string().min(1).max(400),
  composition: z.string().min(1).max(400),
  lighting: z.string().min(1).max(300),
  mood: z.array(z.string().min(1).max(40)).min(1).max(8),
  subjects: z.array(z.string().min(1).max(60)).min(1).max(10),
  typography_observed: z.string().max(300).nullable(),
  style_keywords: z.array(z.string().min(1).max(40)).min(1).max(12),
  camera: z.string().min(1).max(200),
  background: z.string().min(1).max(200),
  quality_notes: z.string().max(300),
  tags: z.array(z.string().min(1).max(40)).min(1).max(15),
  subject_bbox: boxSchema.nullable(),
});
export type AssetAnalysis = z.infer<typeof assetAnalysisSchema>;

export const paletteSwatchSchema = z.object({
  hex,
  proportion: z.number().min(0).max(1),
  name: z.string().optional(),
});
export type PaletteEntry = z.infer<typeof paletteSwatchSchema>;

export const PALETTE_ROLES = ["primary", "secondary", "accent", "neutral"] as const;
export const tastePaletteEntrySchema = z.object({
  hex,
  weight: z.number().min(0).max(1),
  role: z.enum(PALETTE_ROLES),
});
export type TastePaletteEntry = z.infer<typeof tastePaletteEntrySchema>;

/** LLM output when writing the style brief during a taste rebuild. */
export const tasteBriefSchema = z.object({
  style_brief: z.string().min(200).max(2000),
  negative_brief: z.string().min(10).max(1500),
  composition_rules: z.array(z.string().min(1).max(200)).min(1).max(10),
  lighting_rules: z.array(z.string().min(1).max(200)).min(1).max(6),
});
export type TasteBrief = z.infer<typeof tasteBriefSchema>;

// ---------------------------------------------------------------------------
// Taste harness v2 (Claude): learn, direct, judge.
// ---------------------------------------------------------------------------

/** The brand's visual grammar, synthesised from the reference images themselves. */
export const tasteGrammarSchema = z.object({
  essence: z.string().min(10).max(200),
  style_brief: z.string().min(200).max(2200),
  negative_brief: z.string().min(10).max(1500),
  palette_usage: z.string().min(10).max(600),
  lighting_rules: z.array(z.string().min(1).max(200)).min(1).max(6),
  composition_rules: z.array(z.string().min(1).max(200)).min(1).max(8),
  materials: z.array(z.string().min(1).max(120)).max(10),
  motifs: z.array(z.object({ motif: z.string().min(1).max(80), use_when: z.string().min(1).max(200) })).max(10),
  signature_moves: z.array(z.string().min(1).max(240)).min(1).max(8),
  never: z.array(z.string().min(1).max(200)).min(1).max(14),
  mood: z.array(z.string().min(1).max(40)).min(1).max(8),
  gaps: z.array(z.string().min(1).max(240)).max(6),
  confidence: z.enum(["low", "medium", "high"]),
});
export type TasteGrammar = z.infer<typeof tasteGrammarSchema>;
/** What is stored with a profile: the grammar plus where it came from. */
export type StoredTasteGrammar = TasteGrammar & { model: string; images_seen: number; built_at: string };

/** Claude's plan for one generation: the image-model prompt and the references to send. */
export const promptPlanSchema = z.object({
  prompt: z.string().min(20).max(4000),
  reference_ids: z.array(z.string()).max(14),
  avoid: z.string().max(1500),
  rationale: z.string().max(600),
});
export type PromptPlan = z.infer<typeof promptPlanSchema>;

export const CRITIQUE_DEFECTS = [
  "stray_text", "interface_or_frame", "watermark_or_logo", "artifacts", "off_brief", "off_palette", "cluttered",
] as const;
export type CritiqueDefect = (typeof CRITIQUE_DEFECTS)[number];

/** Claude's review of a set of outputs against the brand. Scores are 0–100. */
export const critiqueSchema = z.object({
  outputs: z.array(z.object({
    index: z.number().int().min(1).max(16),
    score: z.number().min(0).max(100),
    palette: z.number().min(0).max(100),
    light: z.number().min(0).max(100),
    composition: z.number().min(0).max(100),
    finish: z.number().min(0).max(100),
    defects: z.array(z.enum(CRITIQUE_DEFECTS)).max(7),
    note: z.string().min(1).max(300),
  })).min(1).max(16),
  revised_prompt: z.string().max(4000),
});
export type Critique = z.infer<typeof critiqueSchema>;

export const brandColorSchema = z.object({
  hex,
  name: z.string().max(40).default(""),
  role: z.enum(PALETTE_ROLES).default("primary"),
});
export const brandFontSchema = z.object({
  family: z.string().min(1).max(80),
  role: z.enum(["heading", "body", "accent"]).default("heading"),
  source: z.enum(["google", "custom", "system"]).default("google"),
});

export const brandKitUpdateSchema = z.object({
  brand_name: z.string().min(1).max(80).optional(),
  website_url: z.string().url().max(300).or(z.literal("")).optional(),
  industry: z.string().max(80).optional(),
  logo_asset_id: uuid.nullable().optional(),
  colors: z.array(brandColorSchema).max(12).optional(),
  fonts: z.array(brandFontSchema).max(6).optional(),
  voice_notes: z.string().max(2000).optional(),
  do_list: z.array(z.string().min(1).max(200)).max(20).optional(),
  dont_list: z.array(z.string().min(1).max(200)).max(20).optional(),
  never_example_asset_ids: z.array(uuid).max(20).optional(),
});
export type BrandKitUpdate = z.infer<typeof brandKitUpdateSchema>;

export const extensionSaveSchema = z
  .object({
    workspace_id: uuid,
    board_id: uuid.nullable().optional(),
    image_url: z.string().url().max(4000).optional(),
    /** data:image/png;base64,... for "Save screenshot of selection". */
    screenshot_data_url: z
      .string()
      .regex(/^data:image\/(png|jpeg|webp);base64,/)
      .max(28_000_000)
      .optional(),
    page_url: z.string().url().max(4000),
    page_title: z.string().max(500).default(""),
    alt_text: z.string().max(1000).default(""),
    natural_width: z.number().int().min(0).max(20000).optional(),
    natural_height: z.number().int().min(0).max(20000).optional(),
  })
  .refine((v) => Boolean(v.image_url) !== Boolean(v.screenshot_data_url), {
    message: "provide exactly one of image_url or screenshot_data_url",
  });
export type ExtensionSaveRequest = z.infer<typeof extensionSaveSchema>;

const presetIds = SIZE_PRESETS.map((p) => p.id) as [string, ...string[]];
export const sizePresetSchema = z.union([
  z.enum(presetIds),
  z.string().regex(/^custom:\d{2,4}x\d{2,4}$/),
]);

export const GENERATION_MODES = [
  "generate",
  "variation",
  "references",
  "edit",
  "inpaint",
  "expand",
  "remove_bg",
  "upscale",
] as const;
export type GenerationMode = (typeof GENERATION_MODES)[number];

export const generateRequestSchema = z
  .object({
    workspace_id: uuid,
    board_id: uuid.nullable().optional(),
    campaign_id: uuid.nullable().optional(),
    mode: z.enum(GENERATION_MODES),
    prompt: z.string().max(2000).default(""),
    size_preset: sizePresetSchema.default("ig_post"),
    num_outputs: z.number().int().min(1).max(12).default(4),
    quality: z.enum(["draft", "final"]).default("final"),
    reference_asset_ids: z.array(uuid).max(14).default([]),
    source_asset_id: uuid.nullable().optional(),
    /** PNG mask for inpaint: white = repaint. */
    mask_data_url: z
      .string()
      .regex(/^data:image\/png;base64,/)
      .max(15_000_000)
      .optional(),
    use_taste: z.boolean().default(true),
    /** Which taste profile (track) to generate with; the workspace's default brand profile when absent. */
    taste_track_id: uuid.nullable().optional(),
    upscale_factor: z.union([z.literal(2), z.literal(4)]).default(2),
    /** Where to place results on the board (generation slots). */
    anchor: z.object({ x: z.number(), y: z.number() }).optional(),
    /** Editor (T6): what each chosen reference supplies (style, light, composition, colour, subject) and how strongly (0 to 100). */
    reference_roles: z
      .array(z.object({ asset_id: uuid, role: z.enum(["style", "light", "composition", "colour", "subject"]), strength: z.number().int().min(0).max(100).default(60) }))
      .max(14)
      .optional(),
    /** Editor (T6): 0 = closer to my taste, 100 = more surprising; 50 when absent. */
    creativity: z.number().int().min(0).max(100).optional(),
    /** Editor (T6): a model picked by hand in Advanced; ignored unless the provider declares it for this request. */
    model_override: z.string().max(120).optional(),
    /** Editor (T6): repeat a request with the same key and the first generation is returned; nothing is charged twice. */
    idempotency_key: z.string().min(8).max(120).regex(/^[\w.:-]+$/).optional(),
  })
  .superRefine((v, ctx) => {
    const needsSource = ["variation", "edit", "inpaint", "expand", "remove_bg", "upscale"];
    if (needsSource.includes(v.mode) && !v.source_asset_id) {
      ctx.addIssue({ code: "custom", message: `${v.mode} requires source_asset_id`, path: ["source_asset_id"] });
    }
    if (v.mode === "inpaint" && !v.mask_data_url) {
      ctx.addIssue({ code: "custom", message: "inpaint requires a mask", path: ["mask_data_url"] });
    }
    // With reference images chosen, the prompt may be empty: the references and the taste say what to make.
    const promptOptional = ["generate", "references"].includes(v.mode) && v.reference_asset_ids.length > 0;
    if (["generate", "edit", "inpaint", "references"].includes(v.mode) && v.prompt.trim().length < 3 && !promptOptional) {
      ctx.addIssue({ code: "custom", message: "prompt is required", path: ["prompt"] });
    }
    if (v.mode === "references" && v.reference_asset_ids.length === 0) {
      ctx.addIssue({ code: "custom", message: "select at least one reference", path: ["reference_asset_ids"] });
    }
  });
export type GenerateRequest = z.infer<typeof generateRequestSchema>;

export const feedbackSchema = z.object({
  workspace_id: uuid,
  generation_id: uuid.nullable().optional(),
  asset_id: uuid,
  rating: z.enum(["approved", "rejected", "favorite"]),
  reason: z.string().max(500).optional(),
});

export const overlaySchema = z.object({
  logo: z.boolean().default(false),
  logo_position: z.enum(["top-left", "top-right", "bottom-left", "bottom-right"]).default("bottom-right"),
  text: z.string().max(140).optional(),
  text_position: z.enum(["top", "center", "bottom"]).default("bottom"),
});

export const exportRequestSchema = z.object({
  workspace_id: uuid,
  asset_ids: z.array(uuid).min(1).max(50),
  presets: z.array(sizePresetSchema).min(1).max(20),
  all_social: z.boolean().default(false),
  format: z.enum(["png", "jpg", "webp", "zip"]).default("zip"),
  file_format: z.enum(["png", "jpg", "webp"]).default("png"),
  fit: z.enum(["smart", "crop", "expand"]).default("smart"),
  overlay: overlaySchema.optional(),
  campaign_id: uuid.nullable().optional(),
  campaign_name: z.string().max(80).default("export"),
});
export type ExportRequest = z.infer<typeof exportRequestSchema>;

export const dmcaSchema = z.object({
  complainant_name: z.string().min(2).max(200),
  complainant_email: z.string().email().max(200),
  complainant_address: z.string().max(500).optional(),
  work_description: z.string().min(10).max(5000),
  infringing_url: z.string().url().max(2000),
  statement_good_faith: z.literal(true),
  statement_accuracy: z.literal(true),
  signature: z.string().min(2).max(200),
});
export type DmcaRequest = z.infer<typeof dmcaSchema>;

export const tasteEditSchema = z.object({
  workspace_id: uuid,
  style_brief: z.string().min(50).max(3000),
  negative_brief: z.string().max(2000),
  palette: z.array(tastePaletteEntrySchema).max(16).optional(),
  mood: z.array(z.string().min(1).max(40)).max(16).optional(),
});

export const campaignCreateSchema = z.object({
  workspace_id: uuid,
  source_board_id: uuid,
  name: z.string().trim().min(1).max(80),
  brief: z.string().trim().min(5).max(2000),
  channels: z.array(z.enum(CHANNEL_IDS as [ChannelId, ...ChannelId[]])).min(1).max(8),
});
