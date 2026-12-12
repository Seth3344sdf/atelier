/**
 * Small text helpers the taste features share: tokens, rule similarity, and a lexicon of
 * opposites used to notice when two rules (or a rule and what someone keeps approving) pull
 * against each other. Pure, safe on the client. Unit tested in tests/unit/taste-advanced.test.ts.
 *
 * The lexicon is deliberately short and literal. It finds contradictions that are plainly there
 * ("soft light" against "hard flash"); it does not try to understand prose.
 */

const STOP = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "over", "under", "they", "them", "then", "than", "when", "only", "should",
  "keep", "feel", "most", "often", "seen", "image", "images", "brand", "about", "every", "frame", "use", "uses", "using", "always", "never",
  "avoid", "not", "without", "are", "its", "our", "your", "has", "have", "one", "any", "all", "set", "let", "but", "too", "very", "more", "less",
  "like", "look", "looks", "make", "made", "where", "which", "while", "each", "per", "can", "may", "must", "does", "don", "out", "off",
]);

/** Lower-case content words of three letters or more, plurals folded. */
export function tokens(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const raw of text.toLowerCase().replace(/sans[\s-]serif/g, "sans").replace(/off[\s-]cent(re|er)/g, "offcentre").split(/[^a-z0-9#]+/)) {
    if (raw.length < 3 || STOP.has(raw)) continue;
    const w = raw.length > 4 && raw.endsWith("s") && !raw.endsWith("ss") ? raw.slice(0, -1) : raw;
    out.push(w.replace(/^centered$/, "centred").replace(/^colou?r(ful|s)?$/, "colour"));
  }
  return out;
}

export function tokenSet(text: string | null | undefined): Set<string> {
  return new Set(tokens(text));
}

/** How many tokens two texts share. */
export function sharedTokens(a: Iterable<string>, b: Set<string>): string[] {
  const out: string[] = [];
  for (const t of new Set(a)) if (b.has(t)) out.push(t);
  return out;
}

/** 0 to 1: shared words over the shorter text's words. Two rules saying the same thing score about 0.6 or more. */
export function textSimilarity(a: string, b: string): number {
  const ta = tokenSet(a);
  const tb = tokenSet(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  const shared = sharedTokens(ta, tb).length;
  return shared / Math.min(ta.size, tb.size);
}

const NEGATIVE = /^(never|no|avoid|don'?t|do not|without|nothing|not)\b/i;
/** "Never use hard flash" is a negative rule; "Use soft light" is a positive one. */
export function isNegativeRule(rule: string): boolean {
  return NEGATIVE.test(rule.trim());
}

export interface Axis {
  key: string;
  label: string;
  a: string[];
  b: string[];
}

/** Pairs of qualities that cannot both be the rule. Words are compared as tokens (see `tokens`). */
export const AXES: Axis[] = [
  { key: "temperature", label: "colour temperature", a: ["warm", "warmer", "amber", "golden"], b: ["cool", "cooler", "cold", "icy"] },
  { key: "light", label: "hardness of light", a: ["soft", "diffused", "diffuse", "gentle", "overcast"], b: ["hard", "harsh", "direct", "flash"] },
  { key: "finish", label: "finish", a: ["matte", "matt", "chalky"], b: ["glossy", "gloss", "shiny", "chrome", "polished", "mirror"] },
  { key: "density", label: "density", a: ["minimal", "sparse", "restrained", "uncluttered", "empty"], b: ["ornate", "busy", "maximal", "cluttered", "dense", "layered"] },
  { key: "key", label: "brightness", a: ["dark", "moody", "shadowy", "black", "dim"], b: ["bright", "airy", "white", "sunlit", "pale"] },
  { key: "saturation", label: "saturation", a: ["muted", "desaturated", "pastel", "subdued", "earthy"], b: ["saturated", "vivid", "neon", "electric", "bold"] },
  { key: "balance", label: "placement", a: ["centred", "symmetrical", "symmetric", "central"], b: ["offcentre", "asymmetrical", "asymmetric"] },
  { key: "type", label: "type classification", a: ["serif"], b: ["sans", "grotesk", "grotesque"] },
  { key: "energy", label: "energy", a: ["calm", "quiet", "serene", "still", "tranquil"], b: ["energetic", "loud", "dynamic", "chaotic", "frenetic"] },
  { key: "form", label: "form", a: ["organic", "natural", "handmade"], b: ["geometric", "synthetic", "artificial", "industrial"] },
  { key: "case", label: "letter case", a: ["uppercase", "capital", "cap"], b: ["lowercase"] },
  { key: "distance", label: "shot scale", a: ["close", "tight", "macro", "closeup"], b: ["wide", "distant", "panoramic"] },
  { key: "colour_count", label: "number of colours", a: ["monochrome", "monochromatic", "tonal"], b: ["multicolour", "multicolor", "rainbow", "polychrome"] },
];

export interface AxisSide {
  axis: Axis;
  side: "a" | "b";
  term: string;
}

/** Which side of which axes a text sits on. A text that names both sides of an axis sits on neither. */
export function axisSides(text: string | Iterable<string>): AxisSide[] {
  const set = typeof text === "string" ? tokenSet(text) : new Set(text);
  const out: AxisSide[] = [];
  for (const axis of AXES) {
    const a = axis.a.find((t) => set.has(t));
    const b = axis.b.find((t) => set.has(t));
    if (a && !b) out.push({ axis, side: "a", term: a });
    else if (b && !a) out.push({ axis, side: "b", term: b });
  }
  return out;
}

export interface RuleConflict {
  axis: string | null;
  why: string;
}

/**
 * Do two rules contradict each other?
 *  - both ask for something, on opposite sides of an axis ("soft light" / "hard flash");
 *  - one forbids what the other asks for (same side of an axis, or mostly the same words).
 * Returns null when they do not, or when it cannot tell.
 */
export function ruleConflict(a: string, b: string): RuleConflict | null {
  const na = isNegativeRule(a);
  const nb = isNegativeRule(b);
  const sa = axisSides(a);
  const sb = axisSides(b);
  if (na === nb) {
    if (na) return null; // two prohibitions never contradict each other
    for (const x of sa) {
      const y = sb.find((s) => s.axis.key === x.axis.key && s.side !== x.side);
      if (y) return { axis: x.axis.key, why: `One asks for ${x.term}, the other for ${y.term} (${x.axis.label}).` };
    }
    return null;
  }
  for (const x of sa) {
    const y = sb.find((s) => s.axis.key === x.axis.key && s.side === x.side);
    if (y) return { axis: x.axis.key, why: `One asks for ${na ? y.term : x.term}, the other rules it out.` };
  }
  const shared = sharedTokens(tokens(a), tokenSet(b));
  const smaller = Math.min(tokenSet(a).size, tokenSet(b).size);
  if (shared.length >= 2 && shared.length / Math.max(1, smaller) >= 0.6) return { axis: null, why: `One asks for “${shared.slice(0, 3).join(" ")}”, the other rules it out.` };
  return null;
}

/** A short stable id for a piece of text (FNV-1a, base 36). Not for security. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function sentenceList(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}
