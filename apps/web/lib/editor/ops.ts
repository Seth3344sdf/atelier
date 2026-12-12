/**
 * Structured edit operations. Pure: safe on the client and unit tested (tests/unit/editor-ops.test.ts).
 *
 * An instruction typed under the image ("make the light warmer and remove the cup") and the direct
 * tools (Remove, Change background, light presets, grade, text) all become a list of `EditOp`.
 * The list is what is stored with the version, shown in the thread and replayed by a treatment;
 * `executionFor` decides how to run it: one image-model call at most, plus local steps (grade,
 * text) that cost nothing.
 *
 *   editOpSchema            the operations
 *   interpretLocal(text)    the basic interpreter used when Claude is not configured or fails
 *   executionFor(ops)       how a list runs: pipeline, compiled instruction, local post-steps
 *   opsLabel(ops)           a short human label for the version strip
 *   treatmentOps(chain)     the part of a version chain that can be repeated on another image
 */
import { z } from "zod";

export const LIGHT_PRESETS = {
  warmer: { label: "Warmer", text: "Make the light warmer: shift the white balance toward amber, as if lit by late sun or tungsten" },
  cooler: { label: "Cooler", text: "Make the light cooler: shift the white balance toward a clean, slightly blue daylight" },
  softer: { label: "Softer", text: "Make the light softer: larger, more diffused source, gentler shadow edges and lower contrast" },
  harder: { label: "Harder", text: "Make the light harder: a small direct source, crisp shadow edges and higher contrast" },
  golden_hour: { label: "Golden hour", text: "Relight as golden hour: low, warm sun from one side, long soft shadows, a gentle glow on the highlights" },
  studio: { label: "Studio", text: "Relight as a clean studio set-up: one large soft key light, subtle fill, neutral white balance, controlled shadows" },
} as const;
export type LightPreset = keyof typeof LIGHT_PRESETS;
export const LIGHT_PRESET_IDS = Object.keys(LIGHT_PRESETS) as [LightPreset, ...LightPreset[]];

const frac = z.number().min(0).max(1);
export const boxSchema = z.object({ x: frac, y: frac, w: frac, h: frac }).refine((b) => b.w > 0.005 && b.h > 0.005, "The selection is too small");
export type Box = z.infer<typeof boxSchema>;

export const textLayerSchema = z.object({
  id: z.string().min(1).max(40),
  text: z.string().min(1).max(140),
  /** Centre of the line, as fractions of the image. */
  x: frac,
  y: frac,
  /** Cap height as a fraction of the image height. */
  size: z.number().min(0.015).max(0.4),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  font: z.string().max(60).regex(/^[\w .'-]*$/, "Font names use letters, numbers and spaces").default(""),
  weight: z.union([z.literal(400), z.literal(700)]).default(400),
});
export type TextLayer = z.infer<typeof textLayerSchema>;

const short = z.string().trim().min(1).max(400);
export const editOpSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("instruct"), text: z.string().trim().min(3).max(1000) }),
  z.object({ type: z.literal("light"), preset: z.enum(LIGHT_PRESET_IDS).optional(), text: short.optional() }),
  /** `selected`: act on the selection sent with the request (a box or a painted mask) instead of a named target. */
  z.object({ type: z.literal("remove"), target: short.optional(), selected: z.boolean().optional() }),
  z.object({ type: z.literal("replace"), with: short, target: short.optional(), selected: z.boolean().optional() }),
  z.object({ type: z.literal("background"), description: z.string().trim().max(400).default(""), asset_id: z.string().uuid().optional() }),
  z.object({ type: z.literal("restyle") }),
  z.object({ type: z.literal("grade"), strength: z.number().min(0).max(1) }),
  z.object({ type: z.literal("text"), layers: z.array(textLayerSchema).min(1).max(8) }),
  z.object({ type: z.literal("expand"), size_preset: z.string().max(40) }),
  z.object({ type: z.literal("upscale"), factor: z.union([z.literal(2), z.literal(4)]) }),
  z.object({ type: z.literal("cutout") }),
]);
export type EditOp = z.infer<typeof editOpSchema>;
export const editOpsSchema = z.array(editOpSchema).min(1).max(6);

const LOCAL_TYPES = ["grade", "text"] as const;
const isLocal = (op: EditOp): op is Extract<EditOp, { type: "grade" | "text" }> => (LOCAL_TYPES as readonly string[]).includes(op.type);
const STANDALONE = ["expand", "upscale", "cutout"];

/** One operation as a sentence for the image model. */
export function opInstruction(op: EditOp): string {
  switch (op.type) {
    case "instruct":
      return op.text.replace(/[.\s]+$/, "");
    case "light":
      return [op.preset ? LIGHT_PRESETS[op.preset].text : "", op.text ?? ""].filter(Boolean).join(". ").replace(/[.\s]+$/, "") || "Improve the lighting";
    case "remove":
      return op.selected
        ? "Remove what is in the marked area and fill it with the surrounding background so no trace remains; add no new object"
        : `Remove ${op.target ?? "the unwanted object"} and fill the space with the surrounding background so no trace remains`;
    case "replace":
      return op.selected ? op.with.replace(/[.\s]+$/, "") : `Replace ${op.target ?? "it"} with ${op.with}`.replace(/[.\s]+$/, "");
    case "background":
      return `Replace the background with ${op.description || "a setting in the brand's own style"}; keep the subject exactly as it is and match the light on it to the new setting`;
    case "restyle":
      return "Restyle the image toward the brand's look (palette, light and finish) while keeping the subject, the composition and the framing exactly as they are";
    case "grade":
      return `Colour grade toward the brand palette (${Math.round(op.strength * 100)}%)`;
    case "text":
      return `Add text: ${op.layers.map((l) => `“${l.text}”`).join(", ")}`;
    case "expand":
      return "Extend the scene beyond its borders seamlessly";
    case "upscale":
      return `Upscale ${op.factor}×`;
    case "cutout":
      return "Remove the background";
  }
}

export type Pipeline = "edit" | "inpaint" | "background" | "restyle" | "expand" | "upscale" | "remove_bg" | "local";

export interface Execution {
  pipeline: Pipeline;
  /** The instruction for the image model ("" for pipelines that take none). */
  prompt: string;
  /** Operations sent to the image model, in order. */
  aiOps: EditOp[];
  /** Grade and text steps applied locally to the result (or straight to the image when there is no AI step). */
  postOps: Extract<EditOp, { type: "grade" | "text" }>[];
  needsSelection: boolean;
}

export class EditPlanError extends Error {}

/**
 * How a list of operations runs. At most one image-model call: several instructions are folded
 * into one edit; a selection edit, an expand, an upscale or a cut-out has to be on its own.
 */
export function executionFor(ops: EditOp[]): Execution {
  const postOps = ops.filter(isLocal);
  const aiOps = ops.filter((o) => !isLocal(o));
  if (aiOps.length === 0) return { pipeline: "local", prompt: "", aiOps, postOps, needsSelection: false };
  const selected = aiOps.filter((o) => (o.type === "remove" || o.type === "replace") && o.selected);
  if (selected.length > 1 || (selected.length === 1 && aiOps.length > 1)) throw new EditPlanError("Edit one selection at a time: apply this first, then the next change.");
  const alone = aiOps.find((o) => STANDALONE.includes(o.type));
  if (alone && aiOps.length > 1) throw new EditPlanError(`${alone.type === "cutout" ? "Removing the background" : alone.type === "expand" ? "Expanding" : "Upscaling"} runs on its own: do it as a separate step.`);
  const [first] = aiOps as [EditOp, ...EditOp[]];
  if (aiOps.length === 1) {
    if (selected.length === 1) return { pipeline: "inpaint", prompt: opInstruction(first), aiOps, postOps, needsSelection: true };
    if (first.type === "background") return { pipeline: "background", prompt: first.description, aiOps, postOps, needsSelection: false };
    if (first.type === "restyle") return { pipeline: "restyle", prompt: opInstruction(first), aiOps, postOps, needsSelection: false };
    if (first.type === "expand") return { pipeline: "expand", prompt: "", aiOps, postOps, needsSelection: false };
    if (first.type === "upscale") return { pipeline: "upscale", prompt: "", aiOps, postOps, needsSelection: false };
    if (first.type === "cutout") return { pipeline: "remove_bg", prompt: "", aiOps, postOps, needsSelection: false };
  }
  const prompt = aiOps.length === 1 ? `${opInstruction(first)}.` : aiOps.map((o, i) => `${i + 1}. ${opInstruction(o)}.`).join(" ");
  return { pipeline: "edit", prompt, aiOps, postOps, needsSelection: false };
}

/** Short label for the version strip and the thread. */
export function opsLabel(ops: EditOp[]): string {
  const one = (op: EditOp): string => {
    switch (op.type) {
      case "instruct": return op.text.length > 30 ? `${op.text.slice(0, 28).trimEnd()}…` : op.text;
      case "light": return op.preset ? `Light: ${LIGHT_PRESETS[op.preset].label.toLowerCase()}` : "Light";
      case "remove": return op.target ? `Remove ${op.target}`.slice(0, 40) : "Remove selection";
      case "replace": return op.selected ? "Edit selection" : `Replace ${op.target ?? ""}`.trim().slice(0, 40);
      case "background": return "New background";
      case "restyle": return "More me";
      case "grade": return `Grade ${Math.round(op.strength * 100)}%`;
      case "text": return "Text";
      case "expand": return "Expand";
      case "upscale": return `Upscale ${op.factor}×`;
      case "cutout": return "Cut out";
    }
  };
  if (ops.length === 0) return "Edit";
  return ops.length === 1 ? one(ops[0]!) : `${one(ops[0]!)} +${ops.length - 1}`;
}

const LIGHT_WORDS: [RegExp, LightPreset][] = [
  [/\bgolden[\s-]?hour\b|\bsunset\b/i, "golden_hour"],
  [/\bstudio (light|lit|lighting)\b/i, "studio"],
  [/\bwarm(er|th)?\b/i, "warmer"],
  [/\bcool(er)?\b|\bcold(er)?\b/i, "cooler"],
  [/\bsoft(er|en)?\b|\bdiffus/i, "softer"],
  [/\bhard(er)?\b|\bcontrast(y|ier)?\b|\bcrisp(er)?\b/i, "harder"],
];

/**
 * The basic interpreter: keyword rules, one clause at a time. It never invents detail; anything
 * it does not recognise is passed through as a plain instruction.
 */
export function interpretLocal(text: string, opts: { hasSelection?: boolean } = {}): EditOp[] {
  const clauses = text.split(/\s*(?:;|\.\s|,?\s+and then\s+|,?\s+then\s+|\s+and\s+(?=(?:remove|delete|erase|make|change|replace|swap|add|turn|upscale|expand|extend)\b))\s*/i).map((c) => c.trim().replace(/[.\s]+$/, "")).filter((c) => c.length >= 3);
  const ops: EditOp[] = [];
  for (const [i, c] of (clauses.length ? clauses : [text.trim()]).entries()) {
    const useSelection = Boolean(opts.hasSelection) && i === 0 && clauses.length <= 1;
    let m: RegExpExecArray | null;
    if ((m = /^(?:please\s+)?(?:remove|delete|erase|get rid of|take out)\s+(?:the\s+)?background\b/i.exec(c))) ops.push({ type: "cutout" });
    else if ((m = /^(?:please\s+)?(?:remove|delete|erase|get rid of|take out)\s+(.+)$/i.exec(c))) {
      const target = m[1]!.trim();
      ops.push(useSelection || /^(this|that|it|the selection|selected( area)?)$/i.test(target) ? { type: "remove", selected: useSelection || undefined, target: useSelection ? undefined : target } : { type: "remove", target });
    } else if ((m = /^(?:change|replace|swap|new)\s+(?:the\s+)?background(?:\s+(?:to|with|for|into)\s+(.+))?$/i.exec(c)) || (m = /^(?:put|place|set)\s+(?:it|this|the \w+)\s+(?:on|in|against)\s+(.+)$/i.exec(c))) {
      ops.push({ type: "background", description: (m[1] ?? "").trim() });
    } else if (/\b(more me|my taste|my style|on[\s-]brand|brand style)\b/i.test(c)) ops.push({ type: "restyle" });
    else if ((m = /^(?:upscale|enlarge|make (?:it )?sharper)(?:.*?\b(2|4)\s*[x×])?/i.exec(c))) ops.push({ type: "upscale", factor: m[1] === "4" ? 4 : 2 });
    else if (useSelection) ops.push({ type: "replace", with: c, selected: true });
    else if ((m = /^(?:replace|swap)\s+(.+?)\s+(?:with|for)\s+(.+)$/i.exec(c))) ops.push({ type: "replace", target: m[1]!.trim(), with: m[2]!.trim() });
    else if (/\b(light|lighting|lit|shadow|shadows|glow|sun|white balance|tone|mood)\b/i.test(c) || /^(?:make (?:it|this|the image) )?(?:a (?:bit|little) )?(?:warmer|cooler|softer|harder)$/i.test(c)) {
      const preset = LIGHT_WORDS.find(([re]) => re.test(c))?.[1];
      ops.push(preset ? { type: "light", preset, text: c } : { type: "light", text: c });
    } else ops.push({ type: "instruct", text: c });
  }
  return ops.slice(0, 6);
}

/** The steps of a version chain that make sense on another image: no selections, no size changes. */
export function treatmentOps(chain: EditOp[][]): EditOp[] {
  const flat = chain.flat().filter((o) => !((o.type === "remove" || o.type === "replace") && o.selected) && !STANDALONE.includes(o.type));
  // Later grades and text replace earlier ones: applying a grade twice is not what was saved.
  const lastGrade = flat.map((o) => o.type).lastIndexOf("grade");
  const lastText = flat.map((o) => o.type).lastIndexOf("text");
  return flat.filter((o, i) => (o.type !== "grade" || i === lastGrade) && (o.type !== "text" || i === lastText)).slice(0, 6);
}

/** Credits a list of operations costs on one image: 1 for the image-model step, 2 for an upscale, 0 for local steps. */
export function opsCredits(ops: EditOp[]): number {
  const ai = ops.filter((o) => !isLocal(o));
  if (ai.length === 0) return 0;
  return ai.some((o) => o.type === "upscale") ? 2 : 1;
}

/** What a generation carries when it was started from the editor (generations.params.editor). */
export interface EditorCtx {
  root_asset_id: string;
  parent_asset_id: string;
  ops: EditOp[];
  pipeline: Pipeline;
  post_ops: Extract<EditOp, { type: "grade" | "text" }>[];
  /** Who turned the instruction into operations. */
  source: "claude" | "local" | "tool";
  /** "Make it more me" renders several candidates for one credit and keeps the valid ones, ranked. */
  candidates?: number;
  background?: { description: string; asset_id?: string };
  treatment_id?: string;
}
