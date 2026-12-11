import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { ZodType, ZodTypeDef } from "zod";
import {
  assetAnalysisSchema,
  colorFamily,
  critiqueSchema,
  promptPlanSchema,
  tasteBriefSchema,
  tasteGrammarSchema,
  CRITIQUE_DEFECTS,
  type AssetAnalysis,
  type Critique,
  type PaletteEntry,
  type PromptPlan,
  type TasteBrief,
  type TasteGrammar,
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

/** An image prepared for Claude: base64 JPEG/PNG, already downscaled. */
export interface ClaudeImage {
  data: string;
  media_type: "image/jpeg" | "image/png";
}

export type ExampleRole =
  | "brand-owned" | "past work" | "product" | "inspiration" | "approved generation"
  | "never example" | "rejected generation";

export interface LabelledImage {
  role: ExampleRole;
  caption?: string | null;
  /** Why it was rejected, when someone said so. */
  note?: string | null;
  image: ClaudeImage;
}

export interface SynthesisInput {
  brandName: string;
  industry: string;
  kit: { colors: string[]; fonts: string[]; doList: string[]; dontList: string[] };
  stats: { palette: { hex: string; role: string; weight: number }[]; mood: string[]; lighting: string[]; composition: string[] };
  positives: LabelledImage[];
  negatives: LabelledImage[];
}

export interface CompileInput {
  userPrompt: string;
  mode: "generate" | "references" | "variation";
  format: { width: number; height: number; ratio: string };
  brand: string; // grammar rendered as text (or the plain style brief)
  negativeBrief: string;
  candidates: { id: string; caption: string | null; userSelected: boolean; image: ClaudeImage }[];
  maxRefs: number;
  imageModel: string;
}

export interface CritiqueInput {
  userPrompt: string;
  prompt: string;
  brand: string;
  negativeBrief: string;
  references: ClaudeImage[];
  outputs: ClaudeImage[];
}

export interface LLMProvider {
  readonly name: string;
  readonly model: string;
  analyzeImage(input: AnalyzeInput, workspaceId?: string | null): Promise<AssetAnalysis>;
  writeTasteBrief(input: TasteBriefInput, workspaceId?: string | null): Promise<TasteBrief>;
  /** Taste harness v2. Only the Claude provider implements these; callers fall back without them. */
  synthesizeTaste?(input: SynthesisInput, workspaceId?: string | null): Promise<TasteGrammar>;
  compileImagePrompt?(input: CompileInput, workspaceId?: string | null): Promise<PromptPlan>;
  critiqueOutputs?(input: CritiqueInput, workspaceId?: string | null): Promise<Critique>;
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

// ---------------------------------------------------------------------------
// Taste harness v2: learn (synthesise the visual grammar from the images),
// direct (compile each image-model prompt and pick its references) and judge
// (score outputs against the brand and propose a revision).
// JSON schemas are deliberately plain; Zod enforces lengths and ranges.
// ---------------------------------------------------------------------------
const STR = { type: "string" } as const;
const STRS = { type: "array", items: STR } as const;
const NUM = { type: "number" } as const;

const GRAMMAR_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["essence", "style_brief", "negative_brief", "palette_usage", "lighting_rules", "composition_rules", "materials", "motifs",
    "signature_moves", "never", "mood", "gaps", "confidence"],
  properties: {
    essence: STR, style_brief: STR, negative_brief: STR, palette_usage: STR,
    lighting_rules: STRS, composition_rules: STRS, materials: STRS,
    motifs: { type: "array", items: { type: "object", additionalProperties: false, required: ["motif", "use_when"], properties: { motif: STR, use_when: STR } } },
    signature_moves: STRS, never: STRS, mood: STRS, gaps: STRS,
    confidence: { type: "string", enum: ["low", "medium", "high"] },
  },
} as const;

const PLAN_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["prompt", "reference_ids", "avoid", "rationale"],
  properties: { prompt: STR, reference_ids: STRS, avoid: STR, rationale: STR },
} as const;

const CRITIQUE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["outputs", "revised_prompt"],
  properties: {
    outputs: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["index", "score", "palette", "light", "composition", "finish", "defects", "note"],
        properties: {
          index: { type: "integer" }, score: NUM, palette: NUM, light: NUM, composition: NUM, finish: NUM,
          defects: { type: "array", items: { type: "string", enum: [...CRITIQUE_DEFECTS] } },
          note: STR,
        },
      },
    },
    revised_prompt: STR,
  },
} as const;

export const SYNTHESIS_SYSTEM = `You are the creative director who has worked with this brand for years. You are writing its visual grammar: the rules an image model needs to make new pictures that a sharp-eyed brand manager would accept as theirs, and that a stranger could tell apart from generic stock or AI imagery.

How to work:
- Study the images, not their labels. Labels only say what role an image plays. Brand-owned work, past work and product photos define the brand. Inspiration shows where it wants to go. Approved generations show what already passes. Never examples and rejected generations mark the boundary: where they differ from the positives, that difference is the most valuable thing you can write down.
- Be specific and visual: materials, finishes and surfaces; light direction, hardness and falloff; lens and distance; where colour sits and in what proportion; composition habits; texture; era and references. "Warm and moody" is not a rule. "One hard key light from the upper left, everything else falling to near-black" is.
- Separate the grammar from the subjects. Subjects that recur are motifs with a "use when", not requirements: a new picture of a perfume bottle should not grow angel wings unless the task invites it.
- Words visible in the images, captions, file titles and the brand's name are not style. Never tell the image model to render text, names or titles.
- Where the evidence is thin or contradictory, say so in gaps and lower your confidence instead of inventing a coherent look.

Fields:
- essence: one sentence under 25 words a designer could pin above the desk.
- style_brief: 130-190 words, imperative, written for an image model: palette use, light, composition, materials and finish, styling, mood. No brand name, no text to render.
- palette_usage: how colour is distributed (ground, accents, proportions), citing hex codes from the measured palette where they fit.
- lighting_rules: 2-5. composition_rules: 3-6. materials: finishes and surfaces that recur.
- motifs: recurring subjects or devices, each with when to use it.
- signature_moves: 3-6 things this brand does that generic work does not, contrasted with the counter-examples where you can.
- never: concrete prohibitions, including every item on the brand's don't-list and what the counter-examples show.
- negative_brief: the never list as comma-separated phrases for a negative prompt.
- mood: 3-6 single words. gaps: what images would sharpen this profile, or none. confidence: low, medium or high.`;

export function compileSystem(imageModel: string): string {
  return `You direct an image model for a brand. Turn the user's request into the one prompt the model will follow, and choose which reference images to attach.

About the image model (${imageModel}): it reads natural language; it treats attached images as strong anchors for subject, style and composition; it renders any words you mention or that appear in its references; it knows nothing about the brand except what you write.

Rules:
- The request decides the subject and the scene. The brand grammar decides how it looks: palette, light, finish, composition, mood. Do not add the brand's motifs unless the request invites them.
- Write one paragraph of 70-160 words: subject first, then setting, light, palette, materials and finish, composition for the stated aspect ratio, then mood. Concrete nouns and adjectives; no lists or headings.
- Name at most three hex colours, only where they help.
- When the references' subjects differ from the request, say how to use them, e.g. "use the attached images only for palette, light and the gold-leaf finish; do not copy their subjects".
- No words, letters, logos or brand names in the picture unless the request asks for specific text; then quote it exactly.
- Describe the picture itself, never an app interface, a phone, a frame or a social-media post.
- reference_ids: the ids of 2 to the stated maximum candidates whose look best serves this request. Always keep candidates marked "selected by the user". Prefer variety over near-duplicates. Return [] if none help.
- avoid: comma-separated negatives from the brand's never-list that matter for this request.
- rationale: one sentence on your choices.`;
}

export const CRITIQUE_SYSTEM = `You are the brand's art director reviewing candidate images before they go to the client. Judge each candidate against the brand grammar and the request.

Score each candidate 0-100 overall (would you ship it as this brand?) and 0-100 for palette, light, composition and finish. Calibrate: 85 and up, ship as is; 70-84, good with small issues; 50-69, recognisably the brand but flawed; below 50, off-brand or broken.

Defects, list every one that applies: stray_text (letters, words or numbers nobody asked for), interface_or_frame (app interface, phone, border, mockup), watermark_or_logo, artifacts (warped anatomy, melted or duplicated parts), off_brief (ignores the request), off_palette, cluttered.

note: one short sentence a designer would act on.
revised_prompt: rewrite the generation prompt to fix the most important problems across the set while keeping what worked, as one paragraph. If every candidate scored 80 or more, return the original prompt unchanged.`;

export class AnthropicLLM implements LLMProvider {
  name = "anthropic";
  private client: Anthropic;
  /** The client can be injected (tests); by default it reads ANTHROPIC_API_KEY. */
  constructor(client?: Anthropic) {
    this.client = client ?? new Anthropic({ apiKey: env().ANTHROPIC_API_KEY, maxRetries: 0 });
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
    maxTokens?: number;
    timeoutMs?: number;
  }): Promise<T> {
    const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: opts.content }];
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await aiCall(
        { provider: this.name, model: this.model, operation: opts.operation, workspaceId: opts.workspaceId, timeoutMs: opts.timeoutMs },
        async (signal) => {
          const r = await this.client.beta.messages.create(
            {
              model: this.model,
              max_tokens: opts.maxTokens ?? 4000,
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

  async synthesizeTaste(input: SynthesisInput, workspaceId?: string | null): Promise<TasteGrammar> {
    return this.structured({
      operation: "taste_synthesis",
      workspaceId,
      system: SYNTHESIS_SYSTEM,
      effort: "high",
      maxTokens: 16000,
      timeoutMs: 300_000,
      jsonSchema: GRAMMAR_JSON_SCHEMA,
      zod: tasteGrammarSchema,
      content: synthesisContent(input),
    });
  }

  async compileImagePrompt(input: CompileInput, workspaceId?: string | null): Promise<PromptPlan> {
    const plan = await this.structured({
      operation: "prompt_compile",
      workspaceId,
      system: compileSystem(input.imageModel),
      effort: "medium",
      maxTokens: 8000,
      timeoutMs: 150_000,
      jsonSchema: PLAN_JSON_SCHEMA,
      zod: promptPlanSchema,
      content: compileContent(input),
    });
    return { ...plan, reference_ids: chooseReferences(plan.reference_ids, input) };
  }

  async critiqueOutputs(input: CritiqueInput, workspaceId?: string | null): Promise<Critique> {
    const c = await this.structured({
      operation: "output_critique",
      workspaceId,
      system: CRITIQUE_SYSTEM,
      effort: "medium",
      maxTokens: 8000,
      timeoutMs: 150_000,
      jsonSchema: CRITIQUE_JSON_SCHEMA,
      zod: critiqueSchema,
      content: critiqueContent(input),
    });
    return completeCritique(c, input.outputs.length, input.prompt);
  }
}

// --- Request builders (pure; exported for tests) ----------------------------
type Block = Anthropic.Beta.BetaContentBlockParam;
const imageBlock = (i: ClaudeImage): Block => ({ type: "image", source: { type: "base64", media_type: i.media_type, data: i.data } });
const text = (t: string): Block => ({ type: "text", text: t });

export function synthesisContent(input: SynthesisInput): Block[] {
  const blocks: Block[] = [
    text([
      `Brand: ${input.brandName || "(unnamed)"}${input.industry ? `, ${input.industry}` : ""}.`,
      `Brand kit colours: ${input.kit.colors.join(", ") || "none set"}. Fonts: ${input.kit.fonts.join(", ") || "none set"}.`,
      `Always: ${input.kit.doList.join("; ") || "nothing listed"}.`,
      `Never (from the brand's don't-list): ${input.kit.dontList.join("; ") || "nothing listed"}.`,
      `Measured across the references (pixel statistics, for orientation only): ${JSON.stringify(input.stats)}`,
      `There are ${input.positives.length} examples and ${input.negatives.length} counter-examples below.`,
    ].join("\n")),
  ];
  let n = 0;
  if (input.positives.length) blocks.push(text("EXAMPLES: this is the brand, or where it wants to go."));
  for (const p of input.positives) {
    n += 1;
    blocks.push(text(`#${n} · ${p.role}${p.caption ? ` · ${p.caption.slice(0, 160)}` : ""}`), imageBlock(p.image));
  }
  if (input.negatives.length) blocks.push(text("COUNTER-EXAMPLES: this is not the brand."));
  for (const p of input.negatives) {
    n += 1;
    blocks.push(text(`#${n} · ${p.role}${p.note ? ` · reason given: ${p.note.slice(0, 200)}` : ""}`), imageBlock(p.image));
  }
  blocks.push(text("Write the brand's visual grammar."));
  return blocks;
}

export function compileContent(input: CompileInput): Block[] {
  const blocks: Block[] = [
    text([
      `Request: ${input.userPrompt.trim() || "(no instruction: make a representative on-brand image)"}`,
      `Mode: ${input.mode === "variation" ? "a variation of the first candidate image" : "a new image"}.`,
      `Aspect ratio ${input.format.ratio}, final size ${input.format.width}×${input.format.height}px.`,
      `Attach at most ${input.maxRefs} references.`,
      `Brand grammar:\n${input.brand}`,
      input.negativeBrief ? `Brand never-list: ${input.negativeBrief}` : "",
      input.candidates.length ? "Candidate references:" : "There are no candidate references; return reference_ids as [].",
    ].filter(Boolean).join("\n")),
  ];
  for (const c of input.candidates) {
    blocks.push(text(`id ${c.id}${c.userSelected ? " · selected by the user" : ""}${c.caption ? ` · ${c.caption.slice(0, 140)}` : ""}`), imageBlock(c.image));
  }
  return blocks;
}

export function critiqueContent(input: CritiqueInput): Block[] {
  const blocks: Block[] = [
    text([
      `Request: ${input.userPrompt.trim() || "(none)"}`,
      `Prompt the image model received:\n${input.prompt}`,
      `Brand grammar:\n${input.brand}`,
      input.negativeBrief ? `Brand never-list: ${input.negativeBrief}` : "",
    ].filter(Boolean).join("\n")),
  ];
  if (input.references.length) {
    blocks.push(text("Brand references, for comparison:"));
    for (const r of input.references) blocks.push(imageBlock(r));
  }
  input.outputs.forEach((o, i) => blocks.push(text(`Candidate ${i + 1}:`), imageBlock(o)));
  blocks.push(text(`Review all ${input.outputs.length} candidates.`));
  return blocks;
}

/** Keep only real candidate ids, always keep the user's own picks, cap at maxRefs. */
export function chooseReferences(chosen: string[], input: Pick<CompileInput, "candidates" | "maxRefs">): string[] {
  const valid = new Set(input.candidates.map((c) => c.id));
  const mustKeep = input.candidates.filter((c) => c.userSelected).map((c) => c.id);
  return [...new Set([...mustKeep, ...chosen.filter((id) => valid.has(id))])].slice(0, Math.max(input.maxRefs, mustKeep.length));
}

/** One review per output, in order; a missing one counts as unscored (50, flagged off_brief). */
export function completeCritique(c: Critique, n: number, prompt: string): Critique {
  const byIndex = new Map(c.outputs.map((o) => [o.index, o]));
  const outputs = Array.from({ length: n }, (_, i) =>
    byIndex.get(i + 1) ?? { index: i + 1, score: 50, palette: 50, light: 50, composition: 50, finish: 50, defects: ["off_brief" as const], note: "Not reviewed." });
  return { outputs, revised_prompt: c.revised_prompt.trim() || prompt };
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
  // Subjects are what recurs in the references (often words from their titles), not what every
  // new image must show or say, so they are offered as motifs.
  let brief = `${input.brandName || "This brand"} imagery feels ${mood}, styled ${kw}. Motifs that recur in the references: ${subjects}; use them only where they suit the task. ` +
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
