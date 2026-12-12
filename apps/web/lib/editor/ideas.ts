/**
 * One-tap ideas for the empty prompt box: drawn from the taste profile and recent work, built
 * locally (no AI call, instant, free). Pure (tests/unit/editor-ops.test.ts).
 */
export interface IdeaInput {
  motifs: { motif: string; use_when?: string }[];
  subjects: string[];
  mood: string[];
  lighting: string[];
  recentPrompts: string[];
  products: number;
}

export interface Idea {
  text: string;
  /** Where it came from, shown under the chip. */
  basis: "taste" | "recent" | "starter";
}

export const STARTER_IDEAS = [
  "Studio hero shot on a seamless backdrop",
  "Flat lay with natural props, top-down",
  "Product in hand, soft window light",
  "Minimal composition with space for a headline",
  "A quiet detail, close up",
  "The same scene at dusk",
];

const clean = (s: string) => s.trim().replace(/\s+/g, " ").replace(/[.;,\s]+$/, "");
const cap = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);
const brief = (s: string, n = 70) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : s);

export function buildIdeas(input: IdeaInput, n = 6): Idea[] {
  const out: Idea[] = [];
  const seen = new Set<string>();
  const push = (text: string, basis: Idea["basis"]) => {
    const t = cap(clean(text));
    const key = t.toLowerCase();
    if (t.length < 8 || t.length > 110 || seen.has(key)) return;
    seen.add(key);
    out.push({ text: t, basis });
  };
  const mood = input.mood.map(clean).filter(Boolean);
  const light = input.lighting.map(clean).filter(Boolean);
  // Recent work first, lightly: one or two "again, differently" ideas.
  for (const p of input.recentPrompts.map(clean).filter((p) => p.length >= 8 && p.length <= 90).slice(0, 2)) push(`${brief(p, 80)}, a new angle`, "recent");
  for (const [i, m] of input.motifs.slice(0, 3).entries()) {
    const l = light[i % Math.max(1, light.length)];
    push(`${clean(m.motif)}${l ? `, ${l.toLowerCase()}` : mood[i] ? `, ${mood[i]!.toLowerCase()} mood` : ""}`, "taste");
  }
  for (const [i, s] of input.subjects.map(clean).filter(Boolean).slice(0, 3).entries()) {
    const m = mood[i % Math.max(1, mood.length)];
    push(`${s}${m ? `, ${m.toLowerCase()}` : ""}${input.products > 0 && i === 0 ? ", with our product" : ""}`, "taste");
  }
  for (const s of STARTER_IDEAS) {
    if (out.length >= n) break;
    push(s, "starter");
  }
  return out.slice(0, n);
}
