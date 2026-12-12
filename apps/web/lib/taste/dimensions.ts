/**
 * Taste core: the six dimensions (colour, lighting, composition, typography, texture, emotion).
 * Pure functions, no I/O, safe on the client. Unit tested in tests/unit/taste-core.test.ts.
 *
 *   deriveDimensions(input)            the local fallback: dimensions from the stored profile, image
 *                                      analysis and the brand kit (also used for versions made before
 *                                      dimensions existed)
 *   editRule(dimensions, edit)         add, edit or remove one rule; throws RuleEditError with a message for people
 *   rulesForPrompt(dimensions)         the short lines the prompt assembler and the harness read
 *   pickDimensionExamples(...)         2 to 3 example images per dimension, deterministic
 */
import { paletteSimilarity, type StoredTasteGrammar, type TasteGrammar, type TastePaletteEntry } from "@atelier/shared";
import { DIMENSIONS, MAX_RULES, MAX_RULE_LENGTH, type Dimension, type DimensionKey, type TasteDimensions, type TypographyDetail } from "./model";

interface Weighted { term: string; weight?: number }

export interface DeriveInput {
  grammar: TasteGrammar | StoredTasteGrammar | null;
  palette: TastePaletteEntry[];
  compositionRules: string[];
  lightingRules: string[];
  compositionObserved?: Weighted[];
  lightingObserved?: Weighted[];
  mood: Weighted[];
  /** Brand kit fonts, and what the image analysis noticed about lettering. */
  fonts: { family: string; role?: string }[];
  typographyObserved: string[];
  /** Style keywords from image analysis (only known during a rebuild). */
  styleKeywords?: string[];
}

const TEXTURE_WORDS = [
  "grain", "grainy", "matte", "gloss", "glossy", "satin", "linen", "paper", "metal", "metallic", "foil", "chrome", "glass", "wood", "stone",
  "marble", "concrete", "ceramic", "velvet", "silk", "leather", "film", "textured", "rough", "smooth", "polished", "brushed", "gold leaf",
  "plaster", "wool", "cotton", "lacquer", "patina", "weathered", "embossed", "holographic",
];

const SERIF = /(serif|garamond|caslon|baskerville|bodoni|didot|times|georgia|playfair|canela|tiempos|cormorant|freight|lora|merriweather)/i;
const SANS = /(sans|helvetica|inter|arial|futura|avenir|grotesk|gotham|proxima|roboto|montserrat|akzidenz|univers|neue|söhne|sohne|dm sans|poppins|manrope)/i;
const MONO = /(mono|courier|code|plex mono|jetbrains)/i;
const SCRIPT = /(script|hand|brush|cursive|calligraph)/i;

/** A coarse classification from a font's family name; null when the name gives no clue. */
export function classifyFont(family: string): string | null {
  if (MONO.test(family)) return "monospace";
  if (/sans/i.test(family)) return "sans serif";
  if (SCRIPT.test(family)) return "script";
  if (SERIF.test(family)) return "serif";
  if (SANS.test(family)) return "sans serif";
  return null;
}

function sentences(text: string, max: number): string[] {
  return text
    .split(/(?<=[.;])\s+/)
    .map((s) => s.trim().replace(/[.;]$/, ""))
    .filter((s) => s.length >= 8)
    .map((s) => s.slice(0, MAX_RULE_LENGTH))
    .slice(0, max);
}

function list(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function clean(rules: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rules) {
    const t = r.trim().slice(0, MAX_RULE_LENGTH);
    if (t.length < 3 || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out.slice(0, MAX_RULES);
}

function typographyDetail(input: DeriveInput): TypographyDetail {
  const families = input.fonts.map((f) => f.family);
  const classes = [...new Set(families.map(classifyFont).filter((c): c is string => Boolean(c)))];
  return {
    classification: classes.length ? list(classes) : null,
    weight: null,
    letter_case: null,
    pairing: families.length >= 2 ? `${families[0]} with ${families[1]}` : families[0] ?? null,
    placement: input.typographyObserved[0] ?? null,
  };
}

/** The local fallback. Says only what the data supports; an empty dimension stays empty. */
export function deriveDimensions(input: DeriveInput): TasteDimensions {
  const g = input.grammar;
  const byRole = (role: string) => input.palette.filter((p) => p.role === role).map((p) => p.hex.toUpperCase());
  const colorRules = g
    ? sentences(g.palette_usage, 4)
    : [
        byRole("primary").length ? `Lead with ${list(byRole("primary"))}` : "",
        byRole("secondary").length ? `Support with ${list(byRole("secondary").slice(0, 3))}` : "",
        byRole("accent").length ? `Use ${list(byRole("accent"))} as the accent, sparingly` : "",
        byRole("neutral").length ? `Keep neutrals to ${list(byRole("neutral").slice(0, 3))}` : "",
      ];
  const color: Dimension = {
    summary: input.palette.length ? `${input.palette.length} colours, led by ${input.palette[0]!.hex.toUpperCase()}.` : "",
    rules: clean(colorRules),
  };

  const observed = (xs?: Weighted[]) => (xs ?? []).slice(0, 3).map((x) => x.term.trim().replace(/[.;,]+$/, "")).filter(Boolean);
  const lighting: Dimension = {
    summary: observed(input.lightingObserved).length ? `Most often seen: ${list(observed(input.lightingObserved))}.` : "",
    rules: clean(input.lightingRules.length ? input.lightingRules : g?.lighting_rules ?? []),
  };
  const composition: Dimension = {
    summary: observed(input.compositionObserved).length ? `Most often seen: ${list(observed(input.compositionObserved))}.` : "",
    rules: clean(input.compositionRules.length ? input.compositionRules : g?.composition_rules ?? []),
  };

  const families = input.fonts.map((f) => f.family);
  const typeRules = [
    ...input.fonts.map((f) => (f.role ? `Set ${f.role} text in ${f.family}` : `Set text in ${f.family}`)),
    ...input.typographyObserved.slice(0, 2).map((o) => `Lettering seen in the images: ${o}`),
  ];
  const typography: TasteDimensions["typography"] = {
    summary: families.length
      ? `Brand type: ${list(families)}.`
      : input.typographyObserved.length ? "No brand fonts set; this is what the images show." : "",
    rules: clean(typeRules),
    detail: typographyDetail(input),
  };

  const textures = g?.materials.length
    ? g.materials
    : (input.styleKeywords ?? []).filter((k) => TEXTURE_WORDS.some((w) => k.toLowerCase().includes(w))).slice(0, 5).map((k) => `Recurring finish: ${k}`);
  const texture: Dimension = { summary: "", rules: clean(textures) };

  const moods = (g?.mood.length ? g.mood : input.mood.map((m) => m.term)).slice(0, 5);
  const emotion: Dimension = {
    summary: g?.essence ?? "",
    rules: clean(moods.length ? [`Should feel ${list(moods)}`] : []),
  };

  return { color, lighting, composition, typography, texture, emotion, source: "local", built_at: new Date().toISOString() };
}

/** A stored version as far as dimensions are concerned. */
export interface ProfileForDimensions {
  dimensions: TasteDimensions | null;
  grammar: TasteGrammar | StoredTasteGrammar | null;
  palette: TastePaletteEntry[];
  composition: { rules?: string[]; observed?: Weighted[] };
  lighting: { rules?: string[]; observed?: Weighted[] };
  mood: Weighted[];
  typography: { fonts?: { family: string; role?: string }[]; observed?: string[] };
}

/** A version's dimensions: the stored ones, or the local derivation for versions made before they existed. */
export function dimensionsOf(p: ProfileForDimensions): TasteDimensions {
  return p.dimensions ?? deriveDimensions({
    grammar: p.grammar,
    palette: p.palette,
    compositionRules: p.composition.rules ?? [],
    lightingRules: p.lighting.rules ?? [],
    compositionObserved: p.composition.observed,
    lightingObserved: p.lighting.observed,
    mood: p.mood,
    fonts: p.typography.fonts ?? [],
    typographyObserved: p.typography.observed ?? [],
  });
}

/** Local fallback for region signals: say how many liked and disliked details each dimension has. */
export function withRegionCounts(d: TasteDimensions, regions: { kind: "region_like" | "region_dislike"; dimensions: DimensionKey[] }[]): TasteDimensions {
  const out = { ...d };
  for (const k of DIMENSIONS) {
    const liked = regions.filter((r) => r.kind === "region_like" && r.dimensions.includes(k)).length;
    const disliked = regions.filter((r) => r.kind === "region_dislike" && r.dimensions.includes(k)).length;
    if (!liked && !disliked) continue;
    const note = [liked ? `${liked} liked detail${liked === 1 ? "" : "s"}` : "", disliked ? `${disliked} disliked detail${disliked === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
    out[k] = { ...d[k], summary: [d[k].summary, `Marked on images: ${note}.`].filter(Boolean).join(" ").slice(0, 400) };
  }
  return out;
}

export class RuleEditError extends Error {}

export type RuleEdit =
  | { op: "add"; dimension: DimensionKey; text: string }
  | { op: "edit"; dimension: DimensionKey; index: number; text: string }
  | { op: "remove"; dimension: DimensionKey; index: number };

/** Apply one edit and return new dimensions (the input is not changed) plus a line for the version history. */
export function editRule(dimensions: TasteDimensions, edit: RuleEdit): { dimensions: TasteDimensions; note: string; before: string | null; after: string | null } {
  const dim = dimensions[edit.dimension];
  const rules = [...dim.rules];
  let before: string | null = null;
  let after: string | null = null;
  if (edit.op !== "remove") {
    after = edit.text.trim();
    if (after.length < 3) throw new RuleEditError("Write the rule as a short sentence.");
    if (after.length > MAX_RULE_LENGTH) throw new RuleEditError(`Keep a rule under ${MAX_RULE_LENGTH} characters.`);
  }
  if (edit.op === "add") {
    if (rules.length >= MAX_RULES) throw new RuleEditError(`A dimension holds at most ${MAX_RULES} rules. Remove one first.`);
    if (rules.some((r) => r.toLowerCase() === after!.toLowerCase())) throw new RuleEditError("That rule is already there.");
    rules.push(after!);
  } else {
    if (!Number.isInteger(edit.index) || edit.index < 0 || edit.index >= rules.length) throw new RuleEditError("That rule no longer exists. Reload and try again.");
    before = rules[edit.index]!;
    if (edit.op === "edit") {
      if (rules.some((r, i) => i !== edit.index && r.toLowerCase() === after!.toLowerCase())) throw new RuleEditError("That rule is already there.");
      rules[edit.index] = after!;
    } else {
      rules.splice(edit.index, 1);
    }
  }
  const verb = edit.op === "add" ? "Added" : edit.op === "edit" ? "Edited" : "Removed";
  return {
    dimensions: { ...dimensions, [edit.dimension]: { ...dim, rules } },
    note: `${verb} a ${edit.dimension === "color" ? "colour" : edit.dimension} rule`,
    before,
    after,
  };
}

/** The lines generation reads. Lighting and composition travel in their own prompt sections already. */
export function rulesForPrompt(d: TasteDimensions | null | undefined, max = 4): { color: string[]; typography: string[]; texture: string[]; emotion: string[] } {
  const take = (k: DimensionKey) => (d ? d[k].rules.slice(0, max) : []);
  return { color: take("color"), typography: take("typography"), texture: take("texture"), emotion: take("emotion") };
}

// ---------------------------------------------------------------------------
// Example images per dimension
// ---------------------------------------------------------------------------

export interface ExampleCandidate {
  id: string;
  palette: { hex: string; proportion: number }[] | null;
  analysis: {
    lighting?: string;
    composition?: string;
    mood?: string[];
    style_keywords?: string[];
    typography_observed?: string | null;
    background?: string;
  } | null;
  /** Dimensions someone marked as liked in a region of this image. */
  liked?: DimensionKey[];
}

const STOP = new Set(["with", "from", "that", "this", "into", "over", "under", "they", "them", "then", "than", "when", "only", "never", "always", "should", "keep", "feel", "most", "often", "seen", "image", "images", "brand", "about", "every", "frame"]);
function words(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w)));
}
function overlap(a: Set<string>, text: string | undefined | null): number {
  if (!text || a.size === 0) return 0;
  let n = 0;
  for (const w of words(text)) if (a.has(w)) n++;
  return n;
}

const NO_TYPE = /^(none|no |n\/a|not )/i;

/**
 * Up to `count` example images per dimension. A liked region wins; otherwise the image whose
 * analysis shares the most words with the dimension (colour: the closest palette). Images are
 * spread across dimensions where there is a choice.
 */
export function pickDimensionExamples(
  candidates: ExampleCandidate[],
  taste: { dimensions: TasteDimensions; palette: { hex: string }[] },
  count = 3,
): Record<DimensionKey, string[]> {
  const used = new Map<string, number>();
  const out = {} as Record<DimensionKey, string[]>;
  for (const d of DIMENSIONS) {
    const dim = taste.dimensions[d];
    const vocab = words(`${dim.summary} ${dim.rules.join(" ")}`);
    const scored = candidates
      .map((c, order) => {
        const a = c.analysis;
        let s = 0;
        if (d === "color") s = c.palette?.length && taste.palette.length ? paletteSimilarity(c.palette, taste.palette) : 0;
        else if (d === "lighting") s = overlap(vocab, a?.lighting) + (a?.lighting ? 0.1 : 0);
        else if (d === "composition") s = overlap(vocab, a?.composition) + (a?.composition ? 0.1 : 0);
        else if (d === "emotion") s = overlap(vocab, a?.mood?.join(" ")) + (a?.mood?.length ? 0.1 : 0);
        else if (d === "texture") s = overlap(vocab, `${a?.style_keywords?.join(" ") ?? ""} ${a?.background ?? ""}`);
        else s = a?.typography_observed && !NO_TYPE.test(a.typography_observed.trim()) ? 1 + overlap(vocab, a.typography_observed) : 0;
        if (c.liked?.includes(d)) s += 5;
        return { id: c.id, s, order };
      })
      .filter((x) => x.s > 0);
    const picked: string[] = [];
    while (picked.length < count && scored.length) {
      scored.sort((x, y) => (y.s - (used.get(y.id) ?? 0) * 0.5) - (x.s - (used.get(x.id) ?? 0) * 0.5) || x.order - y.order);
      const best = scored.shift()!;
      picked.push(best.id);
      used.set(best.id, (used.get(best.id) ?? 0) + 1);
    }
    out[d] = picked;
  }
  return out;
}
