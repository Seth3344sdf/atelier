import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { ZodType, ZodTypeDef } from "zod";
import {
  assetAnalysisSchema,
  colorFamily,
  tasteBriefSchema,
  type AssetAnalysis,
  type PaletteEntry,
  type TasteBrief,
} from "@atelier/shared";
import { env } from "../env";
import { findSubjectBox, imageStats, type ImageStats } from "../image";
import { aiCall, AiPermanentError, anthropicCost } from "./call";

export interface AnalyzeInput {
  buffer: Buffer;
  mime: string;
  palette: PaletteEntry[];
  context: { title?: string | null; alt?: string | null; filename?: string | null; isBrandOwned?: boolean };
}

export interface TasteBriefInput {
  brandName: string;
  industry: string;
  palette: { hex: string; role: string; weight: number }[];
  mood: string[];
  subjects: string[];
  styleKeywords: string[];
  lighting: string[];
  composition: string[];
  doList: string[];
  dontList: string[];
  rejectedPatterns: string[];
  fonts: string[];
}

export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  analyzeImage(input: AnalyzeInput, workspaceId?: string | null): Promise<AssetAnalysis>;
  writeTasteBrief(input: TasteBriefInput, workspaceId?: string | null): Promise<TasteBrief>;
}

// JSON schemas sent to the model (structured outputs). Zod remains the source of
// truth and validates every response.
const ANALYSIS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "caption", "composition", "lighting", "mood", "subjects", "typography_observed", "style_keywords",
    "camera", "background", "quality_notes", "tags", "subject_bbox",
  ],
  properties: {
    caption: { type: "string" },
    composition: { type: "string" },
    lighting: { type: "string" },
    mood: { type: "array", items: { type: "string" } },
    subjects: { type: "array", items: { type: "string" } },
    typography_observed: { type: ["string", "null"] },
    style_keywords: { type: "array", items: { type: "string" } },
    camera: { type: "string" },
    background: { type: "string" },
    quality_notes: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    subject_bbox: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: false,
          required: ["x", "y", "width", "height"],
          properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } },
        },
      ],
    },
  },
} as const;

const BRIEF_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["style_brief", "negative_brief", "composition_rules", "lighting_rules"],
  properties: {
    style_brief: { type: "string" },
    negative_brief: { type: "string" },
    composition_rules: { type: "array", items: { type: "string" } },
    lighting_rules: { type: "array", items: { type: "string" } },
  },
} as const;

const ANALYSIS_SYSTEM = `You are a senior art director cataloguing visual references for a brand's private moodboard.
Describe only what is visible. Be concrete and visual (materials, light direction, lens feel, colour, layout).
Field rules:
- caption: one sentence, <= 30 words.
- mood: 2-6 single words. subjects: 1-6 short noun phrases. style_keywords: 3-10 short keywords. tags: 4-12 lowercase search tags.
- typography_observed: describe any visible type (style, weight, placement) or null if none.
- subject_bbox: the main subject's bounding box in normalised 0..1 image coordinates (x, y = top-left), or null if there is no single subject.`;

const BRIEF_SYSTEM = `You write the Brand Taste brief that conditions an image generator for one brand.
Write in the imperative, visual and specific: palette usage, light, composition, materials, styling, mood.
style_brief must be 120-200 words. negative_brief lists concrete things to avoid (comma-separated phrases), including every item from the brand's don't-list and rejected patterns.
composition_rules: 3-6 short rules. lighting_rules: 2-4 short rules.`;

class AnthropicLLM implements LLMProvider {
  name = "anthropic";
  private client: Anthropic;
  constructor() {
    this.client = new Anthropic({ apiKey: env().ANTHROPIC_API_KEY, maxRetries: 0 });
  }
  get model() {
    return env().ANTHROPIC_MODEL;
  }

  /**
   * Structured-output call validated with Zod. On invalid JSON / schema
   * mismatch it retries exactly once, feeding back the validation error.
   */
  private async structured<T>(opts: {
    operation: string;
    workspaceId?: string | null;
    system: string;
    content: Anthropic.Beta.BetaContentBlockParam[];
    jsonSchema: Record<string, unknown>;
    zod: ZodType<T, ZodTypeDef, unknown>;
    effort: "low" | "medium" | "high";
  }): Promise<T> {
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: opts.content }];
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await aiCall(
        { provider: this.name, model: this.model, operation: opts.operation, workspaceId: opts.workspaceId },
        async (signal) => {
          const r = await this.client.beta.messages.create(
            {
              model: this.model,
              max_tokens: 4000,
              betas: ["server-side-fallback-2026-07-01"],
              fallbacks: "default",
              system: opts.system,
              output_config: { effort: opts.effort, format: { type: "json_schema", schema: opts.jsonSchema } },
              messages,
            },
            { signal },
          );
          return { result: r, costUsd: anthropicCost(r.model, r.usage.input_tokens, r.usage.output_tokens) };
        },
      );
      if (res.stop_reason === "refusal") throw new AiPermanentError("model declined the request");
      const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      let problem: string;
      try {
        const parsed = opts.zod.safeParse(JSON.parse(text));
        if (parsed.success) return parsed.data;
        problem = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      } catch {
        problem = "response was not valid JSON";
      }
      messages.push({ role: "assistant", content: text || "(empty)" });
      messages.push({ role: "user", content: `That output was invalid (${problem}). Return corrected JSON only.` });
    }
    throw new AiPermanentError(`${opts.operation}: invalid structured output after retry`);
  }

  async analyzeImage(input: AnalyzeInput, workspaceId?: string | null): Promise<AssetAnalysis> {
    const media = (["image/jpeg", "image/png", "image/webp", "image/gif"] as const).find((m) => m === input.mime) ?? "image/jpeg";
    const ctx = [
      input.context.title && `Page/source title: ${input.context.title}`,
      input.context.alt && `Alt text: ${input.context.alt}`,
      input.context.filename && `Filename: ${input.context.filename}`,
      `Extracted palette: ${input.palette.map((p) => `${p.hex} (${Math.round(p.proportion * 100)}%)`).join(", ")}`,
    ]
      .filter(Boolean)
      .join("\n");
    const result = await this.structured({
      operation: "analyze_asset",
      workspaceId,
      system: ANALYSIS_SYSTEM,
      effort: "low",
      jsonSchema: ANALYSIS_JSON_SCHEMA,
      zod: assetAnalysisSchema,
      content: [
        { type: "image", source: { type: "base64", media_type: media, data: input.buffer.toString("base64") } },
        { type: "text", text: `Analyse this image.\n${ctx}` },
      ],
    });
    return { ...result, tags: normalizeTags(result.tags) };
  }

  async writeTasteBrief(input: TasteBriefInput, workspaceId?: string | null): Promise<TasteBrief> {
    return this.structured({
      operation: "taste_brief",
      workspaceId,
      system: BRIEF_SYSTEM,
      effort: "medium",
      jsonSchema: BRIEF_JSON_SCHEMA,
      zod: tasteBriefSchema,
      content: [{ type: "text", text: `Aggregated signals for the brand (JSON):\n${JSON.stringify(input, null, 2)}` }],
    });
  }
}

export function normalizeTags(tags: string[]): string[] {
  return [...new Set(tags.map((t) => t.toLowerCase().trim().replace(/\s+/g, " ")).filter((t) => t.length > 1 && t.length <= 40))].slice(0, 15);
}

// ---------------------------------------------------------------------------
// Local (offline) provider: deterministic heuristics from pixel statistics.
// ---------------------------------------------------------------------------
const STOP = new Set(["the", "and", "for", "with", "from", "image", "photo", "img", "jpg", "jpeg", "png", "webp", "copy", "final", "file", "untitled", "this", "that", "your"]);

function contextWords(ctx: AnalyzeInput["context"]): string[] {
  const text = [ctx.title, ctx.alt, ctx.filename?.replace(/\.[a-z0-9]+$/i, "")].filter(Boolean).join(" ");
  return [...new Set(text.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)))].slice(0, 6);
}

export function heuristicAnalysis(stats: ImageStats, palette: PaletteEntry[], ctx: AnalyzeInput["context"], bbox: AssetAnalysis["subject_bbox"]): AssetAnalysis {
  const mood: string[] = [];
  if (stats.brightness > 0.62) mood.push("airy", "optimistic");
  else if (stats.brightness < 0.35) mood.push("moody", "dramatic");
  else mood.push("grounded");
  if (stats.saturation > 0.45) mood.push("vibrant", "energetic");
  else if (stats.saturation < 0.18) mood.push("muted", "calm");
  if (stats.warmth > 0.15) mood.push("warm");
  else if (stats.warmth < -0.15) mood.push("cool");
  if (stats.edgeDensity < 0.06) mood.push("minimal");
  const lighting =
    stats.brightness > 0.62
      ? `High-key, ${stats.contrast > 0.6 ? "crisp" : "soft diffused"} light with ${stats.warmth > 0.1 ? "warm" : "neutral"} tones`
      : stats.brightness < 0.35
        ? `Low-key lighting with deep shadows and ${stats.contrast > 0.6 ? "strong" : "gentle"} contrast`
        : `Balanced natural light, ${stats.contrast > 0.6 ? "punchy" : "even"} contrast`;
  const orientation = stats.aspect > 1.15 ? "landscape" : stats.aspect < 0.87 ? "portrait" : "square";
  const placement = bbox
    ? `${bbox.x + bbox.width / 2 < 0.4 ? "left-weighted" : bbox.x + bbox.width / 2 > 0.6 ? "right-weighted" : "centred"} subject occupying ~${Math.round(bbox.width * bbox.height * 100)}% of the frame`
    : "all-over composition without a single dominant subject";
  const families = [...new Set(palette.filter((p) => p.proportion > 0.1).map((p) => colorFamily(p.hex)))];
  const words = contextWords(ctx);
  const subjects = words.length > 0 ? words.slice(0, 4) : [bbox ? "product" : "scene"];
  const style = [
    stats.edgeDensity < 0.06 ? "minimal" : stats.edgeDensity > 0.2 ? "detailed" : "clean",
    stats.saturation > 0.45 ? "bold colour" : stats.saturation < 0.18 ? "desaturated" : "natural colour",
    stats.contrast > 0.6 ? "high contrast" : "soft contrast",
    orientation,
  ];
  const tags = normalizeTags([...words, ...families, ...mood.slice(0, 3), orientation, ...(ctx.isBrandOwned ? ["brand"] : [])]);
  return {
    caption: `${families.slice(0, 2).join(" and ") || "Neutral"} ${orientation} image${words.length ? ` featuring ${words.slice(0, 3).join(", ")}` : ""}.`,
    composition: `${orientation[0]!.toUpperCase()}${orientation.slice(1)} frame, ${placement}.`,
    lighting,
    mood: [...new Set(mood)].slice(0, 6),
    subjects,
    typography_observed: null,
    style_keywords: style,
    camera: bbox && bbox.width * bbox.height < 0.25 ? "Medium-wide shot, standard lens" : "Close-to-medium shot, standard lens",
    background: stats.edgeDensity < 0.06 ? "Clean, uncluttered background" : "Textured environmental background",
    quality_notes: "Heuristic analysis (local provider) — set ANTHROPIC_API_KEY for vision-model analysis.",
    tags: tags.length >= 1 ? tags : ["image"],
    subject_bbox: bbox,
  };
}

function countWords(s: string) {
  return s.split(/\s+/).filter(Boolean).length;
}

export function heuristicBrief(input: TasteBriefInput): TasteBrief {
  const primary = input.palette.filter((p) => p.role === "primary").map((p) => p.hex);
  const secondary = input.palette.filter((p) => p.role === "secondary").map((p) => p.hex);
  const accent = input.palette.filter((p) => p.role === "accent").map((p) => p.hex);
  const neutral = input.palette.filter((p) => p.role === "neutral").map((p) => p.hex);
  const mood = input.mood.slice(0, 5).join(", ") || "considered, confident";
  const subjects = input.subjects.slice(0, 5).join(", ") || "the product";
  const kw = input.styleKeywords.slice(0, 6).join(", ") || "clean, modern";
  const light = input.lighting[0] ?? "soft natural light";
  const comp = input.composition[0] ?? "a single clear focal point";
  let brief = `${input.brandName || "This brand"} imagery feels ${mood}. Build every frame around ${subjects}, styled ${kw}. ` +
    `Lead with the primary palette ${primary.join(", ") || "of the brand"}, support it with ${secondary.join(", ") || "complementary tones"}, ` +
    `and reserve ${accent.join(", ") || "a single accent colour"} for small moments of emphasis; ground layouts in neutrals such as ${neutral.join(", ") || "off-white and charcoal"}. ` +
    `Light it with ${light.toLowerCase()}. Compose with ${comp.toLowerCase()} and leave generous negative space for copy. ` +
    `Keep surfaces tactile and real, edges crisp, and styling uncluttered so the subject reads instantly at thumbnail size. ` +
    `${input.industry ? `It should feel credible for ${input.industry} audiences. ` : ""}` +
    `${input.doList.length ? `Always: ${input.doList.slice(0, 4).join("; ")}. ` : ""}` +
    `Favour honest materials, consistent colour grading across a set, and a calm hierarchy: one hero, one supporting element, one accent.`;
  const pad = " Treat each image as part of a cohesive campaign: repeat colour, light and framing decisions so a grid of posts reads as one brand at a glance.";
  while (countWords(brief) < 120) brief += pad;
  const words = brief.split(/\s+/);
  if (words.length > 200) brief = words.slice(0, 200).join(" ");
  const negatives = [
    ...input.dontList,
    ...input.rejectedPatterns,
    "cluttered layouts",
    "off-palette neon colours",
    "distorted text or logos",
    "watermarks",
    "low resolution artefacts",
  ];
  return tasteBriefSchema.parse({
    style_brief: brief,
    negative_brief: [...new Set(negatives)].join(", "),
    composition_rules: [comp, "One clear focal point", "Leave negative space for copy", "Keep horizons level and edges clean"].slice(0, 6),
    lighting_rules: [light, "Consistent colour temperature across a set"],
  });
}

class LocalLLM implements LLMProvider {
  name = "local";
  model = "heuristic-v1";
  async analyzeImage(input: AnalyzeInput, workspaceId?: string | null) {
    return aiCall({ provider: this.name, model: this.model, operation: "analyze_asset", workspaceId, retries: 0 }, async () => {
      const [stats, bbox] = await Promise.all([imageStats(input.buffer), findSubjectBox(input.buffer)]);
      return { result: assetAnalysisSchema.parse(heuristicAnalysis(stats, input.palette, input.context, bbox)), costUsd: 0 };
    });
  }
  async writeTasteBrief(input: TasteBriefInput, workspaceId?: string | null) {
    return aiCall({ provider: this.name, model: this.model, operation: "taste_brief", workspaceId, retries: 0 }, async () => ({
      result: heuristicBrief(input),
      costUsd: 0,
    }));
  }
}

let provider: LLMProvider | null = null;
export function llmProvider(): LLMProvider {
  provider ??= env().llmProvider === "anthropic" ? new AnthropicLLM() : new LocalLLM();
  return provider;
}
