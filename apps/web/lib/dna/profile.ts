/**
 * From quiz answers to a Taste DNA result: pure functions, no I/O.
 *
 *   axisScores(images, history)        each axis as a tally of the picks: a lean in [-1, 1] and the pair counts behind it
 *   personalityBars(scores)            plain labelled bars with a one-line reading each (B5)
 *   localName(scores, picks, seed)     a two or three word name composed from the top axes (B2 fallback)
 *   localDescription(...)              60 to 90 words, second person, concrete (B7 fallback)
 *   buildPalette(picked)               5 to 6 colours with roles from the picked images' palettes (B3)
 *   typePairing(scores)                a headline and body pairing from TYPE_PAIRINGS (B4)
 *   moodboard(images, scores, picks)   6 to 9 images of the quiz set nearest the profile (B6)
 *   compatibility(a, b)                a percentage with where two profiles agree and differ (B11)
 *
 * Everything is derived from what the person chose. Nothing here describes their character.
 */
import { hexToRgb, rgbToLab, type LAB } from "@atelier/shared";

const hexToLab = (hex: string): LAB => rgbToLab(hexToRgb(hex));
import { AXES, AXIS_INFO, DOMAIN_LABEL, clamp, rng, type AxisKey, type AxisVector, type Domain, type QuizImage } from "./axes";
import type { Answered } from "./adaptive";

export type Lean = "clear" | "slight" | "balanced";

export interface AxisScore {
  axis: AxisKey;
  /** -1 (low pole) to +1 (high pole): how consistently the picks went one way, shrunk towards 0 when few pairs tested it. */
  value: number;
  lean: Lean;
  /** Learning pairs that clearly differed on this axis. */
  pairs: number;
  /** Of those, how many went to the side of the lean (to the high pole when there is no lean). */
  toward: number;
}

/**
 * Thresholds on `value`, set by simulation (tests/unit/dna-adaptive): someone answering at random
 * crosses SLIGHT_LEAN on about one axis in five and CLEAR_LEAN on fewer than one in ten; someone
 * with a real preference crosses SLIGHT_LEAN on that axis about four times in five. Ten learning
 * comparisons cannot support finer claims than that.
 */
export const SLIGHT_LEAN = 0.42;
export const CLEAR_LEAN = 0.62;
/** A pair "differs" on an axis when the two labels are at least this far apart. */
export const PAIR_DIFFERS = 0.3;
/** No lean is named from fewer pairs than this. */
export const MIN_PAIRS = 3;
/** Pseudo-evidence for "no preference": keeps an axis tested by one or two pairs near the middle. */
const SHRINK = 1.5;

const leanOf = (value: number): Lean => (Math.abs(value) >= CLEAR_LEAN ? "clear" : Math.abs(value) >= SLIGHT_LEAN ? "slight" : "balanced");

/**
 * Each axis as a tally of the person's own picks: for every learning pair, the picked image's
 * label minus the other's. Held-out pairs, skips and "neither" are left out.
 */
export function axisScores(images: Map<string, QuizImage>, history: Pick<Answered, "left" | "right" | "holdout" | "choice">[]): AxisScore[] {
  return AXES.map((axis) => {
    let net = 0, total = 0, pairs = 0, high = 0;
    for (const h of history) {
      if (h.holdout || (h.choice !== "left" && h.choice !== "right")) continue;
      const l = images.get(h.left), r = images.get(h.right);
      if (!l || !r) continue;
      const d = (h.choice === "left" ? 1 : -1) * (l.axes[axis] - r.axes[axis]);
      net += d;
      total += Math.abs(d);
      if (Math.abs(d) >= PAIR_DIFFERS) { pairs++; if (d > 0) high++; }
    }
    const value = clamp(net / (total + SHRINK));
    // Fewer than MIN_PAIRS pairs is an anecdote, whatever they say.
    const lean = pairs >= MIN_PAIRS ? leanOf(value) : "balanced";
    return { axis, value, lean, pairs, toward: value < 0 && lean !== "balanced" ? pairs - high : high };
  });
}

/** Scores from plain values, for comparisons and tests. */
export function scoresFromValues(values: Partial<AxisVector>): AxisScore[] {
  return AXES.map((axis) => { const value = clamp(values[axis] ?? 0); return { axis, value, lean: leanOf(value), pairs: 0, toward: 0 }; });
}

export const scoreVector = (scores: AxisScore[]): AxisVector =>
  Object.fromEntries(scores.map((s) => [s.axis, s.value])) as AxisVector;

/** Axes ordered by how strongly the person leans, strongest first; balanced axes are left out. */
export function leadingAxes(scores: AxisScore[]): AxisScore[] {
  return scores.filter((s) => s.lean !== "balanced").sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
}

const poleOf = (s: AxisScore) => (s.value >= 0 ? AXIS_INFO[s.axis].high : AXIS_INFO[s.axis].low);

export interface PersonalityBar {
  axis: AxisKey;
  name: string;
  low: string;
  high: string;
  /** Position of the marker in five steps: 0 (low pole) to 4 (high pole). No decimals are shown. */
  step: 0 | 1 | 2 | 3 | 4;
  lean: Lean;
  reading: string;
}

export function personalityBars(scores: AxisScore[]): PersonalityBar[] {
  return scores.map((s) => {
    const info = AXIS_INFO[s.axis];
    const pole = poleOf(s);
    const step = (s.lean === "balanced" ? 2 : s.value > 0 ? (s.lean === "clear" ? 4 : 3) : s.lean === "clear" ? 0 : 1) as PersonalityBar["step"];
    const count = s.pairs > 0 ? `${s.toward} of ${s.pairs} pair${s.pairs === 1 ? "" : "s"}` : "";
    const reading =
      s.lean === "balanced"
        ? s.pairs === 0
          ? "Too few of your pairs differed on this to say."
          : s.pairs < MIN_PAIRS
            ? `Only ${s.pairs} of your pairs differed on this: too few to call a lean.`
          : `No lean either way: ${count} went to the ${info.high.label.toLowerCase()} side.`
        : s.lean === "clear"
          ? `A clear lean: you kept ${pole.phrase}${count ? `, in ${count} that differed on this` : ""}.`
          : `A slight lean towards ${pole.phrase}${count ? ` (${count})` : ""}.`;
    return { axis: s.axis, name: info.name, low: info.low.label, high: info.high.label, step, lean: s.lean, reading };
  });
}

/** The domain most of the picks came from, when one stands out. */
export function favouriteDomain(picked: QuizImage[]): Domain | null {
  if (picked.length < 4) return null;
  const n = new Map<Domain, number>();
  for (const p of picked) n.set(p.domain, (n.get(p.domain) ?? 0) + 1);
  const [top, second] = [...n.entries()].sort((a, b) => b[1] - a[1]);
  if (!top || top[1] < 3 || (second && second[1] === top[1])) return null;
  return top[0];
}

/** Two or three words composed from the strongest axes. */
export function localName(scores: AxisScore[], seed: number): string {
  const lead = leadingAxes(scores);
  const r = rng(seed + 31);
  const pick = <T,>(list: readonly T[]) => list[Math.floor(r() * list.length)]!;
  if (lead.length === 0) return "Open Field";
  const first = poleOf(lead[0]!);
  if (lead.length === 1) return `${pick(first.adjectives)} ${pick(first.nouns)}`;
  const second = poleOf(lead[1]!);
  if (lead.length === 2) return `${pick(second.adjectives)} ${pick(first.nouns)}`;
  const third = poleOf(lead[2]!);
  return `${pick(second.adjectives)} ${pick(third.adjectives)} ${pick(first.nouns)}`;
}

const countWords = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** 60 to 90 words, second person, built from the leading axes, the palette and the picks. */
export function localDescription(input: { scores: AxisScore[]; palette: PaletteColour[]; picked: QuizImage[]; answered: number }): string {
  const lead = leadingAxes(input.scores);
  const domain = favouriteDomain(input.picked);
  const parts: string[] = [];
  if (lead.length === 0) {
    parts.push("Your choices did not settle on one direction: you moved between warm and cool, plain and decorated, old and new without a pattern we would be honest to name.");
    parts.push("That range is a result in itself. A few more comparisons would show whether there is a quieter thread running through it.");
  } else {
    parts.push(`Across ${input.answered} comparisons you kept choosing ${poleOf(lead[0]!).phrase}.`);
    if (lead[1]) parts.push(`Next to that, you went for ${poleOf(lead[1]).phrase}${lead[2] ? `, and for ${poleOf(lead[2]).phrase}` : ""}.`);
    const against = lead.slice(0, 2).map((s) => (s.value >= 0 ? AXIS_INFO[s.axis].low : AXIS_INFO[s.axis].high).label.toLowerCase());
    parts.push(`You passed over the ${against.join(" and the ")} options when they were offered.`);
  }
  const ground = input.palette.find((p) => p.role === "Ground");
  const accent = input.palette.find((p) => p.role === "Accent");
  if (ground && accent) parts.push(`The pictures you picked share a palette that rests on ${describeHex(ground.hex)} and is lifted by ${describeHex(accent.hex)}.`);
  if (domain) parts.push(`Most of your picks came from ${DOMAIN_LABEL[domain]}.`);
  const maker = input.picked.find((p) => p.creator && p.creator !== "Unknown");
  if (maker) parts.push(`${maker.title} by ${maker.creator} is typical of what you chose.`);
  let text = parts.join(" ");
  const fillers = [
    "This reading comes only from the images you chose here, and it will sharpen as you save and rate more.",
    "Use it as a starting brief: a palette, a light and a level of detail to hold a set of images together.",
    "Nothing here is fixed, and you can retake the comparisons whenever your eye changes.",
  ];
  for (const f of fillers) {
    if (countWords(text) >= 62) break;
    text += ` ${f}`;
  }
  // Trim whole sentences from the end if the optional parts made it too long.
  while (countWords(text) > 90) {
    const cut = text.replace(/\s*[^.]+\.\s*$/, "");
    if (cut === text || countWords(cut) < 60) break;
    text = cut;
  }
  return text;
}

/** A plain name for a colour: "a deep slate blue". Used in descriptions and as alt text for swatches. */
export function describeHex(hex: string): string {
  const [L, a, b] = hexToLab(hex);
  const c = Math.hypot(a, b);
  const tone = L < 22 ? "near-black" : L < 40 ? "deep" : L < 62 ? "mid" : L < 82 ? "pale" : "off-white";
  if (c < 9) return L < 22 ? "near-black" : L > 86 ? "off-white" : `${tone} grey`;
  const h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  const hue =
    h < 20 ? "rose" : h < 48 ? "terracotta" : h < 78 ? "ochre" : h < 105 ? "olive" : h < 160 ? "green" : h < 200 ? "teal"
      : h < 255 ? "slate blue" : h < 300 ? "blue" : h < 335 ? "violet" : "rose";
  const soft = c < 22 ? "muted " : "";
  return tone === "near-black" ? `a near-black ${hue}` : tone === "off-white" ? `an off-white ${hue}` : `a ${tone} ${soft}${hue}`;
}

// ---------------------------------------------------------------------------
// Palette (B3)
// ---------------------------------------------------------------------------
export type PaletteRole = "Ground" | "Primary" | "Secondary" | "Accent" | "Highlight" | "Shadow";

export interface PaletteColour {
  hex: string;
  role: PaletteRole;
  /** Share of the picked images this colour (and its near neighbours) covers, 0 to 1. */
  weight: number;
  name: string;
}

const labDist = (x: LAB, y: LAB) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);

/**
 * Merge the measured palettes of the picked images into 5 to 6 colours. Colours closer than
 * MERGE_DISTANCE in Lab are one colour; each image counts equally (optionally weighted).
 */
export const MERGE_DISTANCE = 16;
export function buildPalette(picked: { palette: { hex: string; proportion: number }[]; weight?: number }[], size = 6): PaletteColour[] {
  interface Cluster { hex: string; lab: LAB; weight: number; best: number }
  const clusters: Cluster[] = [];
  for (const img of picked) {
    const w = img.weight ?? 1;
    for (const c of img.palette) {
      if (!/^#[0-9a-fA-F]{6}$/.test(c.hex)) continue;
      const lab = hexToLab(c.hex);
      const share = c.proportion * w;
      const near = clusters.find((k) => labDist(k.lab, lab) < MERGE_DISTANCE);
      if (near) {
        near.weight += share;
        if (share > near.best) { near.best = share; near.hex = c.hex.toLowerCase(); near.lab = lab; }
      } else clusters.push({ hex: c.hex.toLowerCase(), lab, weight: share, best: share });
    }
  }
  if (clusters.length === 0) return [];
  const total = clusters.reduce((s, c) => s + c.weight, 0) || 1;
  const chroma = (c: Cluster) => Math.hypot(c.lab[1], c.lab[2]);
  const byWeight = [...clusters].sort((a, b) => b.weight - a.weight);
  const chosen: { c: Cluster; role: PaletteRole }[] = [];
  const take = (c: Cluster | undefined, role: PaletteRole) => {
    if (c && !chosen.some((x) => x.c === c)) chosen.push({ c, role });
  };
  // Ground: what most of the pictures are made of. Accent: the most saturated colour that is
  // more than a trace. Highlight and Shadow: the lightest and darkest. The rest by weight.
  take(byWeight[0], "Ground");
  const meaningful = byWeight.filter((c) => c.weight / total >= 0.02);
  take([...meaningful].sort((a, b) => chroma(b) - chroma(a)).find((c) => !chosen.some((x) => x.c === c)), "Accent");
  take(byWeight.find((c) => !chosen.some((x) => x.c === c)), "Primary");
  take(byWeight.find((c) => !chosen.some((x) => x.c === c)), "Secondary");
  take([...meaningful].sort((a, b) => b.lab[0] - a.lab[0]).find((c) => !chosen.some((x) => x.c === c)), "Highlight");
  take([...meaningful].sort((a, b) => a.lab[0] - b.lab[0]).find((c) => !chosen.some((x) => x.c === c)), "Shadow");
  const order: PaletteRole[] = ["Ground", "Primary", "Secondary", "Accent", "Highlight", "Shadow"];
  return chosen
    .slice(0, size)
    .sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role))
    .map(({ c, role }) => ({ hex: c.hex, role, weight: Math.round((c.weight / total) * 100) / 100, name: describeHex(c.hex).replace(/^an? /, "") }));
}

// ---------------------------------------------------------------------------
// Typography (B4)
// ---------------------------------------------------------------------------
export interface TypePairing {
  id: string;
  headline: { family: string; file: string; weight: number; style?: "italic" };
  body: { family: string; file: string; weight: number };
  /** Where this pairing sits on the axes; only the axes that matter for it. */
  fit: Partial<AxisVector>;
  /** Finishes "… because". */
  why: string;
}

/**
 * Open-licence fonts only (SIL Open Font License 1.1), self-hosted from public/quiz/fonts.
 * See public/quiz/fonts/LICENSES.md for the source of each file.
 */
export const TYPE_PAIRINGS: TypePairing[] = [
  {
    id: "cormorant-inter",
    headline: { family: "Cormorant Garamond", file: "cormorant-garamond-500.woff2", weight: 500 },
    body: { family: "Inter", file: "inter-400.woff2", weight: 400 },
    fit: { era: -0.7, ornament: 0.2, light: -0.4, chroma: -0.3, energy: -0.3 },
    why: "a high-contrast old-style serif carries the archival, soft-lit pictures you chose, and a plain sans keeps the reading text out of its way",
  },
  {
    id: "playfair-source",
    headline: { family: "Playfair Display", file: "playfair-display-600.woff2", weight: 600 },
    body: { family: "Source Serif 4", file: "source-serif-4-400.woff2", weight: 400 },
    fit: { ornament: 0.7, era: -0.5, light: 0.4, warmth: 0.3 },
    why: "its sharp, decorative contrast suits the ornate, strongly lit images you picked, with a steady text serif underneath",
  },
  {
    id: "fraunces-work",
    headline: { family: "Fraunces", file: "fraunces-500.woff2", weight: 500 },
    body: { family: "Work Sans", file: "work-sans-400.woff2", weight: 400 },
    fit: { warmth: 0.7, form: -0.6, chroma: 0.2, light: -0.2 },
    why: "its soft, slightly wobbly curves echo the warm, organic shapes in your picks, and a friendly grotesque keeps paragraphs easy",
  },
  {
    id: "space-grotesk-inter",
    headline: { family: "Space Grotesk", file: "space-grotesk-500.woff2", weight: 500 },
    body: { family: "Inter", file: "inter-400.woff2", weight: 400 },
    fit: { era: 0.8, form: 0.5, ornament: -0.4, warmth: -0.3 },
    why: "its engineered, slightly technical letters match the futuristic, constructed images you chose",
  },
  {
    id: "archivo-plex",
    headline: { family: "Archivo", file: "archivo-700.woff2", weight: 700 },
    body: { family: "IBM Plex Mono", file: "ibm-plex-mono-400.woff2", weight: 400 },
    fit: { form: 0.8, light: 0.6, energy: 0.4, ornament: -0.3 },
    why: "a heavy grotesque with a monospace beside it gives the hard edges and grids in your picks the weight they need",
  },
  {
    id: "syne-work",
    headline: { family: "Syne", file: "syne-700.woff2", weight: 700 },
    body: { family: "Work Sans", file: "work-sans-400.woff2", weight: 400 },
    fit: { energy: 0.8, chroma: 0.7, era: 0.3 },
    why: "its wide, loud forms keep up with the saturated, busy compositions you kept choosing",
  },
  {
    id: "instrument-inter",
    headline: { family: "Instrument Serif", file: "instrument-serif-400.woff2", weight: 400 },
    body: { family: "Inter", file: "inter-400.woff2", weight: 400 },
    fit: { ornament: -0.7, energy: -0.6, chroma: -0.4, light: -0.2 },
    why: "a narrow, quiet serif set large with a neutral sans leaves the empty space in your picks undisturbed",
  },
  {
    id: "bodoni-jost",
    headline: { family: "Bodoni Moda", file: "bodoni-moda-500.woff2", weight: 500 },
    body: { family: "Jost", file: "jost-400.woff2", weight: 400 },
    fit: { light: 0.7, warmth: -0.5, ornament: -0.2, form: 0.3, chroma: -0.2 },
    why: "hairline-and-slab contrast suits the cool, hard-lit images you chose, with a geometric sans to match",
  },
  {
    id: "dm-serif-jost",
    headline: { family: "DM Serif Display", file: "dm-serif-display-400.woff2", weight: 400 },
    body: { family: "Jost", file: "jost-400.woff2", weight: 400 },
    fit: { chroma: 0.5, warmth: 0.4, ornament: 0.3, energy: 0.2, era: -0.2 },
    why: "a full-bodied display serif stands up to the strong colour in your picks, and a geometric sans keeps it modern",
  },
];

export function typePairing(scores: AxisScore[]): TypePairing {
  const v = scoreVector(scores);
  let best = TYPE_PAIRINGS.find((p) => p.id === "instrument-inter")!;
  let bestScore = -Infinity;
  for (const p of TYPE_PAIRINGS) {
    let s = 0, norm = 0;
    for (const [axis, w] of Object.entries(p.fit) as [AxisKey, number][]) { s += w * v[axis]; norm += w * w; }
    const score = s / Math.sqrt(norm || 1);
    if (score > bestScore + 1e-9) { bestScore = score; best = p; }
  }
  // With no lean at all every pairing scores zero: the neutral default stands.
  return bestScore <= 0.02 ? TYPE_PAIRINGS.find((p) => p.id === "instrument-inter")! : best;
}

// ---------------------------------------------------------------------------
// Moodboard (B6)
// ---------------------------------------------------------------------------
/**
 * 6 to 9 images nearest the profile. Picked images come first when they fit; the rest are chosen
 * for fit while spreading across domains (no more than three from one domain) and leaving out
 * images the person rejected.
 */
export function moodboard(images: QuizImage[], scores: AxisScore[], opts: { picked?: string[]; rejected?: string[]; size?: number } = {}): QuizImage[] {
  const size = Math.min(9, Math.max(6, opts.size ?? 9));
  const v = scoreVector(scores);
  const picked = new Set(opts.picked ?? []);
  const rejected = new Set(opts.rejected ?? []);
  const fit = (img: QuizImage) => {
    let s = 0;
    for (const a of AXES) s += v[a] * img.axes[a];
    return s + (picked.has(img.id) ? 0.6 : 0);
  };
  const ranked = images.filter((i) => !rejected.has(i.id)).map((i) => ({ i, s: fit(i) })).sort((a, b) => b.s - a.s || a.i.id.localeCompare(b.i.id));
  const out: QuizImage[] = [];
  const perDomain = new Map<Domain, number>();
  for (const { i } of ranked) {
    const n = perDomain.get(i.domain) ?? 0;
    if (n >= 3) continue;
    out.push(i);
    perDomain.set(i.domain, n + 1);
    if (out.length >= size) break;
  }
  for (const { i } of ranked) {
    if (out.length >= size) break;
    if (!out.includes(i)) out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Compatibility (B11)
// ---------------------------------------------------------------------------
export interface Compatibility {
  /** 0 to 100, whole number. */
  percent: number;
  /** Axes both lean the same way on. */
  agree: { axis: AxisKey; label: string }[];
  /** Axes they lean opposite ways on, widest gap first. */
  differ: { axis: AxisKey; a: string; b: string; gap: number }[];
  /** Axes at least one of them has no lean on. */
  open: AxisKey[];
  summary: string;
}

/**
 * How alike two profiles are. Each axis contributes 1 - |a - b| / 2 (1 when identical, 0 when at
 * opposite ends), weighted by how much the two lean on it, so axes neither cares about barely count.
 * With no lean anywhere the answer is 50: nothing to compare.
 */
export function compatibility(a: AxisScore[], b: AxisScore[]): Compatibility {
  const va = scoreVector(a), vb = scoreVector(b);
  let sum = 0, weight = 0;
  const agree: Compatibility["agree"] = [];
  const differ: Compatibility["differ"] = [];
  const open: AxisKey[] = [];
  for (const axis of AXES) {
    const x = va[axis], y = vb[axis];
    const w = 0.15 + Math.max(Math.abs(x), Math.abs(y));
    sum += w * (1 - Math.abs(x - y) / 2);
    weight += w;
    const info = AXIS_INFO[axis];
    const leanA = Math.abs(x) >= SLIGHT_LEAN, leanB = Math.abs(y) >= SLIGHT_LEAN;
    if (!leanA || !leanB) open.push(axis);
    else if (Math.sign(x) === Math.sign(y)) agree.push({ axis, label: (x > 0 ? info.high : info.low).label });
    else differ.push({ axis, a: (x > 0 ? info.high : info.low).label, b: (y > 0 ? info.high : info.low).label, gap: Math.abs(x - y) });
  }
  differ.sort((p, q) => q.gap - p.gap);
  const anyLean = AXES.some((k) => Math.abs(va[k]) >= SLIGHT_LEAN || Math.abs(vb[k]) >= SLIGHT_LEAN);
  const percent = anyLean ? Math.round((sum / weight) * 100) : 50;
  const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  const bits: string[] = [];
  if (agree.length) bits.push(`You both lean ${list(agree.map((x) => x.label.toLowerCase()))}.`);
  if (differ.length) bits.push(`You part ways on ${list(differ.map((d) => `${AXIS_INFO[d.axis].name.toLowerCase()} (${d.a.toLowerCase()} against ${d.b.toLowerCase()})`))}.`);
  if (!agree.length && !differ.length) bits.push("Neither of you leaned the same way on anything yet, so this figure says little.");
  return { percent, agree, differ, open, summary: bits.join(" ") };
}

/**
 * One image from each person's picks that shows where they differ most (or, when they do not
 * differ, where they agree most).
 */
export function tellingPair(c: Compatibility, pickedA: QuizImage[], pickedB: QuizImage[]): { axis: AxisKey; a: QuizImage; b: QuizImage; kind: "differ" | "agree" } | null {
  if (!pickedA.length || !pickedB.length) return null;
  const top = c.differ[0];
  if (top) {
    const axis = top.axis;
    const hi = (list: QuizImage[], sign: number) => [...list].sort((x, y) => sign * (y.axes[axis] - x.axes[axis]))[0]!;
    const aHigh = top.a === AXIS_INFO[axis].high.label;
    return { axis, a: hi(pickedA, aHigh ? 1 : -1), b: hi(pickedB, aHigh ? -1 : 1), kind: "differ" };
  }
  const shared = c.agree[0];
  if (!shared) return null;
  const axis = shared.axis;
  const sign = shared.label === AXIS_INFO[axis].high.label ? 1 : -1;
  const a = [...pickedA].sort((x, y) => sign * (y.axes[axis] - x.axes[axis]))[0]!;
  const b = [...pickedB].filter((x) => x.id !== a.id).sort((x, y) => sign * (y.axes[axis] - x.axes[axis]))[0] ?? pickedB[0]!;
  return { axis, a, b, kind: "agree" };
}
