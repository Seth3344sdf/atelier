/**
 * Pure logic behind the board's "ideas": grouping, duplicates, coverage gaps, contrast, search
 * scoring and the local (no-AI) versions of the description, brief and identity sheet.
 * No database or network here, so everything is unit-tested directly.
 */
import { hexToRgb, rgbToHsl } from "@atelier/shared";

export interface InsightImage {
  id: string;
  caption: string | null;
  tags: string[];
  palette: { hex: string; proportion: number }[] | null;
  analysis: {
    composition?: string; lighting?: string; mood?: string[]; subjects?: string[]; style_keywords?: string[];
    camera?: string; background?: string; typography_observed?: string | null;
  } | null;
  embedding: number[] | null;
  phash: string | null;
}

// ---------------------------------------------------------------------------
// Vectors
// ---------------------------------------------------------------------------
export function cos(a: number[] | null | undefined, b: number[] | null | undefined): number {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export function centroid(vectors: number[][]): number[] | null {
  if (!vectors.length) return null;
  const out = new Array<number>(vectors[0]!.length).fill(0);
  for (const v of vectors) for (let i = 0; i < out.length; i++) out[i]! += v[i] ?? 0;
  return out.map((x) => x / vectors.length);
}

/** Bits that differ between two hex hashes of the same length (64 when they cannot be compared). */
export function hamming(a: string | null, b: string | null): number {
  if (!a || !b || a.length !== b.length) return 64;
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16);
    while (x) {
      n += x & 1;
      x >>= 1;
    }
  }
  return n;
}

// ---------------------------------------------------------------------------
// Colour reading of one image, from its measured palette
// ---------------------------------------------------------------------------
export interface Tone {
  /** 0 dark … 1 light */
  lightness: number;
  /** 0 grey … 1 vivid */
  saturation: number;
  /** -1 cool … 1 warm (0 when the image is near-neutral) */
  warmth: number;
}

export function toneOf(palette: InsightImage["palette"]): Tone | null {
  if (!palette?.length) return null;
  let l = 0, s = 0, w = 0, total = 0, chroma = 0;
  for (const p of palette) {
    let hsl: [number, number, number];
    try {
      hsl = rgbToHsl(hexToRgb(p.hex));
    } catch {
      continue;
    }
    const [h, sat, light] = hsl;
    const weight = p.proportion || 1 / palette.length;
    const hue = h > 1 ? h : h * 360;
    const satN = sat > 1 ? sat / 100 : sat;
    const lightN = light > 1 ? light / 100 : light;
    l += lightN * weight;
    s += satN * weight;
    // Warm around orange (30°), cool around blue (210°). Weighted by real colourfulness: HSL
    // saturation is inflated for near-black and near-white, which carry almost no hue.
    const c = satN * (1 - Math.abs(2 * lightN - 1));
    w += Math.cos(((hue - 30) * Math.PI) / 180) * c * weight;
    chroma += c * weight;
    total += weight;
  }
  if (!total) return null;
  const strength = Math.min(1, chroma / total / 0.12);
  return { lightness: l / total, saturation: s / total, warmth: chroma > 0 ? Math.max(-1, Math.min(1, (w / chroma) * strength)) : 0 };
}

const words = (s: string | null | undefined) => (s ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
const STOP = new Set(["the", "and", "with", "for", "that", "this", "from", "into", "over", "image", "photo", "picture", "photograph", "shot", "showing", "against", "are", "has", "its"]);

/** Everything known about an image as lower-case text, for keyword tests. */
export function textOf(img: InsightImage): string {
  const a = img.analysis ?? {};
  return [img.caption, img.tags.join(" "), a.composition, a.lighting, (a.mood ?? []).join(" "), (a.subjects ?? []).join(" "), (a.style_keywords ?? []).join(" "), a.camera, a.background, a.typography_observed]
    .filter(Boolean).join(" ").toLowerCase();
}

function topTerms(images: InsightImage[], pick: (i: InsightImage) => string[], n: number, exclude = new Set<string>()): string[] {
  const count = new Map<string, number>();
  for (const img of images) for (const t of new Set(pick(img).map((x) => x.toLowerCase().trim()))) if (t && !exclude.has(t) && !STOP.has(t)) count.set(t, (count.get(t) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([t]) => t);
}

const toneWord = (t: Tone | null) => (!t ? "" : t.lightness < 0.33 ? "Dark" : t.lightness > 0.68 ? "Light" : t.saturation < 0.18 ? "Muted" : t.warmth > 0.3 ? "Warm" : t.warmth < -0.3 ? "Cool" : "Mid-tone");

function meanTone(images: InsightImage[]): Tone | null {
  const tones = images.map((i) => toneOf(i.palette)).filter((t): t is Tone => Boolean(t));
  if (!tones.length) return null;
  const avg = (k: keyof Tone) => tones.reduce((s, t) => s + t[k], 0) / tones.length;
  return { lightness: avg("lightness"), saturation: avg("saturation"), warmth: avg("warmth") };
}

// ---------------------------------------------------------------------------
// C13 Organise: group by visual similarity and name the groups
// ---------------------------------------------------------------------------
export interface Cluster {
  name: string;
  ids: string[];
}

/** A short label from what the group shares and the rest of the board does not. */
export function nameCluster(group: InsightImage[], all: InsightImage[], taken = new Set<string>()): string {
  const common = new Set(topTerms(all, (i) => [...(i.analysis?.subjects ?? []), ...i.tags], 2).filter((t) => all.filter((i) => textOf(i).includes(t)).length > all.length * 0.7));
  const term = topTerms(group, (i) => [...(i.analysis?.subjects ?? []), ...(i.analysis?.mood ?? []), ...i.tags], 4, common)[0];
  const tone = toneWord(meanTone(group));
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  let name = term && tone ? `${tone} ${term}` : term ? cap(term) : tone || "Group";
  let n = 2;
  const base = name;
  while (taken.has(name.toLowerCase())) name = `${base} ${n++}`;
  taken.add(name.toLowerCase());
  return name;
}

/**
 * Deterministic k-means over embeddings (farthest-point start). Images without an embedding are
 * grouped by tone instead. Returns 2 to 6 groups for 4+ images, one group otherwise.
 */
export function clusterImages(images: InsightImage[], want?: number): Cluster[] {
  if (images.length < 4) return images.length ? [{ name: nameCluster(images, images), ids: images.map((i) => i.id) }] : [];
  const withVec = images.filter((i) => i.embedding?.length);
  let groups: InsightImage[][];
  if (withVec.length >= images.length * 0.6 && withVec.length >= 4) {
    const k = Math.max(2, Math.min(6, want ?? Math.round(Math.sqrt(withVec.length / 2)), withVec.length));
    const centres: number[][] = [withVec[0]!.embedding!];
    while (centres.length < k) {
      let best = withVec[0]!, bestD = -1;
      for (const img of withVec) {
        const d = Math.min(...centres.map((c) => 1 - cos(img.embedding, c)));
        if (d > bestD) {
          bestD = d;
          best = img;
        }
      }
      centres.push(best.embedding!);
    }
    let assign = new Array<number>(withVec.length).fill(0);
    for (let iter = 0; iter < 12; iter++) {
      const next = withVec.map((img) => centres.reduce((bi, c, ci) => (cos(img.embedding, c) > cos(img.embedding, centres[bi]!) ? ci : bi), 0));
      for (let c = 0; c < k; c++) {
        const m = centroid(withVec.filter((_, i) => next[i] === c).map((i) => i.embedding!));
        if (m) centres[c] = m;
      }
      const same = next.every((v, i) => v === assign[i]);
      assign = next;
      if (same) break;
    }
    groups = Array.from({ length: k }, (_, c) => withVec.filter((_, i) => assign[i] === c));
    // Images with no embedding join the group whose tone is nearest.
    for (const img of images.filter((i) => !i.embedding?.length)) {
      const t = toneOf(img.palette);
      let bi = 0, bd = Infinity;
      groups.forEach((g, gi) => {
        const m = meanTone(g);
        const d = t && m ? Math.abs(t.lightness - m.lightness) + Math.abs(t.warmth - m.warmth) / 2 : 1;
        if (g.length && d < bd) {
          bd = d;
          bi = gi;
        }
      });
      groups[bi]!.push(img);
    }
  } else {
    const bucket = (i: InsightImage) => toneWord(toneOf(i.palette)) || "Other";
    const map = new Map<string, InsightImage[]>();
    for (const img of images) map.set(bucket(img), [...(map.get(bucket(img)) ?? []), img]);
    groups = [...map.values()];
  }
  const taken = new Set<string>();
  return groups.filter((g) => g.length).sort((a, b) => b.length - a.length).map((g) => ({ name: nameCluster(g, images, taken), ids: g.map((i) => i.id) }));
}

// ---------------------------------------------------------------------------
// C17 Duplicates and repetition
// ---------------------------------------------------------------------------
export const DUP = { phashNear: 6, cosNear: 0.965, cosRepetitive: 0.9, repetitiveMin: 3 } as const;

export interface DuplicateReport {
  /** The same library image placed more than once. */
  exact: { asset_id: string; count: number }[];
  /** Different files that are the same picture (resized, recompressed, lightly cropped). */
  near: { ids: string[]; reason: "hash" | "embedding" }[];
  /** Three or more images that say the same thing. */
  repetitive: { ids: string[] }[];
}

function unions(n: number) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
  return { find, join: (a: number, b: number) => { parent[find(a)] = find(b); } };
}

export function findDuplicates(images: InsightImage[], placements: string[] = images.map((i) => i.id)): DuplicateReport {
  const counts = new Map<string, number>();
  for (const id of placements) counts.set(id, (counts.get(id) ?? 0) + 1);
  const exact = [...counts.entries()].filter(([, c]) => c > 1).map(([asset_id, count]) => ({ asset_id, count }));

  const nearU = unions(images.length), repU = unions(images.length);
  const byHash = new Set<number>();
  for (let i = 0; i < images.length; i++) {
    for (let j = i + 1; j < images.length; j++) {
      const h = hamming(images[i]!.phash, images[j]!.phash);
      const c = cos(images[i]!.embedding, images[j]!.embedding);
      if (h <= DUP.phashNear) {
        nearU.join(i, j);
        byHash.add(i).add(j);
      } else if (c >= DUP.cosNear) nearU.join(i, j);
      if (c >= DUP.cosRepetitive) repU.join(i, j);
    }
  }
  const collect = (u: ReturnType<typeof unions>) => {
    const m = new Map<number, number[]>();
    images.forEach((_, i) => m.set(u.find(i), [...(m.get(u.find(i)) ?? []), i]));
    return [...m.values()];
  };
  const near = collect(nearU).filter((g) => g.length > 1).map((g) => ({ ids: g.map((i) => images[i]!.id), reason: g.some((i) => byHash.has(i)) ? ("hash" as const) : ("embedding" as const) }));
  const nearKeys = new Set(near.map((g) => [...g.ids].sort().join()));
  const repetitive = collect(repU).filter((g) => g.length >= DUP.repetitiveMin).map((g) => ({ ids: g.map((i) => images[i]!.id) })).filter((g) => !nearKeys.has([...g.ids].sort().join()));
  return { exact, near, repetitive };
}

// ---------------------------------------------------------------------------
// C18 What's missing: coverage of six dimensions
// ---------------------------------------------------------------------------
export const COVERAGE_MIN_IMAGES = 4;

interface Bucket { key: string; label: string; test: (text: string, img: InsightImage, tone: Tone | null) => boolean; search: string }
const has = (...ks: string[]) => (t: string) => ks.some((k) => t.includes(k));
export const COVERAGE: { dimension: string; label: string; buckets: Bucket[] }[] = [
  { dimension: "subjects", label: "Subjects", buckets: [
    { key: "people", label: "people", test: has("person", "people", "portrait", "woman", "man ", "model", "face", "hands", "figure"), search: "portrait of a person" },
    { key: "product", label: "product or object", test: has("product", "bottle", "object", "packag", "still life", "jar", "box"), search: "product still life" },
    { key: "place", label: "place or setting", test: has("landscape", "interior", "architecture", "building", "room", "street", "nature", "sky", "sea", "forest", "garden"), search: "interior or landscape setting" },
    { key: "detail", label: "detail or texture", test: has("detail", "texture", "macro", "close-up", "closeup", "pattern", "surface"), search: "texture detail close-up" },
  ] },
  { dimension: "shot_scale", label: "Shot scale", buckets: [
    { key: "close", label: "close-ups", test: has("close-up", "closeup", "close up", "macro", "detail", "tight crop"), search: "close-up detail" },
    { key: "medium", label: "mid shots", test: has("medium shot", "mid shot", "half-length", "waist", "tabletop", "eye level", "eye-level"), search: "medium shot" },
    { key: "wide", label: "wide shots", test: has("wide", "landscape", "aerial", "establishing", "full-length", "panoram", "distant"), search: "wide establishing shot" },
  ] },
  { dimension: "light", label: "Light", buckets: [
    { key: "soft", label: "soft light", test: has("soft", "diffus", "overcast", "even light", "gentle"), search: "soft diffused light" },
    { key: "hard", label: "hard light", test: has("hard light", "harsh", "direct sun", "strong shadow", "high contrast", "spotlight", "flash"), search: "hard light strong shadows" },
    { key: "low", label: "low light", test: (t, _i, tone) => has("low-key", "low key", "dark", "night", "moody", "dim", "candle")(t) || Boolean(tone && tone.lightness < 0.25), search: "dark moody low light" },
  ] },
  { dimension: "palette", label: "Palette range", buckets: [
    { key: "dark", label: "dark tones", test: (_t, _i, tone) => Boolean(tone && tone.lightness < 0.35), search: "dark tones" },
    { key: "light", label: "light tones", test: (_t, _i, tone) => Boolean(tone && tone.lightness > 0.65), search: "light airy tones" },
    { key: "accent", label: "a saturated accent", test: (_t, img) => (img.palette ?? []).some((p) => { try { const s = rgbToHsl(hexToRgb(p.hex))[1]; return (s > 1 ? s / 100 : s) > 0.6 && p.proportion > 0.04; } catch { return false; } }), search: "bold saturated colour accent" },
    { key: "neutral", label: "neutrals", test: (_t, _i, tone) => Boolean(tone && tone.saturation < 0.15), search: "neutral muted tones" },
  ] },
  { dimension: "texture", label: "Texture and material", buckets: [
    { key: "material", label: "material references", test: has("texture", "fabric", "paper", "stone", "metal", "wood", "glass", "grain", "linen", "ceramic", "leather", "marble", "foil", "chrome"), search: "material texture surface" },
  ] },
  { dimension: "type", label: "Type and graphics", buckets: [
    { key: "type", label: "typography or graphic references", test: (t, img) => Boolean(img.analysis?.typography_observed) || has("typograph", "lettering", "poster", "logo", "type ", "font", "graphic", "layout")(t), search: "typography poster lettering" },
  ] },
];

export interface CoverageGap {
  dimension: string;
  dimension_label: string;
  missing: string;
  /** One specific sentence the user can act on. */
  suggestion: string;
  /** Words for the library / stock search. */
  search: string;
}
export interface CoverageReport {
  enough: boolean;
  sample: number;
  covered: { dimension: string; label: string; present: string[]; counts: Record<string, number> }[];
  gaps: CoverageGap[];
}

export function coverage(images: InsightImage[]): CoverageReport {
  const facts = images.map((img) => ({ img, text: textOf(img), tone: toneOf(img.palette) }));
  const covered = COVERAGE.map((d) => {
    const counts = Object.fromEntries(d.buckets.map((b) => [b.key, facts.filter((f) => b.test(f.text, f.img, f.tone)).length]));
    return { dimension: d.dimension, label: d.label, present: d.buckets.filter((b) => counts[b.key]! > 0).map((b) => b.label), counts };
  });
  if (images.length < COVERAGE_MIN_IMAGES) return { enough: false, sample: images.length, covered, gaps: [] };
  const flavour = topTerms(images, (i) => [...(i.analysis?.mood ?? []), ...(i.analysis?.style_keywords ?? [])], 2).join(" ");
  const gaps: (CoverageGap & { weight: number })[] = [];
  COVERAGE.forEach((d, di) => {
    const c = covered[di]!.counts;
    for (const b of d.buckets) {
      if (c[b.key]! > 0) continue;
      const others = d.buckets.filter((o) => c[o.key]! > 0).map((o) => o.label);
      gaps.push({
        dimension: d.dimension, dimension_label: d.label, missing: b.label,
        suggestion: others.length ? `No ${b.label} yet; the board has ${others.join(" and ")}.` : `Nothing here shows ${b.label} yet.`,
        search: `${b.search} ${flavour}`.trim(),
        // A dimension with nothing at all matters more than one missing bucket of several.
        weight: (others.length ? 1 : 2) + (d.buckets.length === 1 ? 0.5 : 0) - di * 0.01,
      });
    }
  });
  // At most two gaps per dimension, 3 to 5 overall.
  const perDim = new Map<string, number>();
  const picked = gaps.sort((a, b) => b.weight - a.weight).filter((g) => {
    const n = perDim.get(g.dimension) ?? 0;
    perDim.set(g.dimension, n + 1);
    return n < 2;
  }).slice(0, 5).map(({ weight: _w, ...g }) => g);
  return { enough: true, sample: images.length, covered, gaps: picked };
}

// ---------------------------------------------------------------------------
// C16 Contrast: the board's strongest axes and what opposes them
// ---------------------------------------------------------------------------
export interface Axis {
  key: "lightness" | "warmth" | "saturation";
  /** What the board is, e.g. "dark". */
  board_is: string;
  /** What contrasts with it, e.g. "light". */
  opposite: string;
  /** -1 … 1: how far the board sits from the middle. */
  lean: number;
  search: string;
}

export function boardAxes(images: InsightImage[]): Axis[] {
  const t = meanTone(images);
  if (!t) return [];
  const axes: Axis[] = [
    { key: "lightness", lean: (t.lightness - 0.5) * 2, board_is: t.lightness < 0.5 ? "dark" : "light", opposite: t.lightness < 0.5 ? "light and airy" : "dark and low-key", search: t.lightness < 0.5 ? "bright airy high-key" : "dark moody low-key" },
    { key: "warmth", lean: t.warmth, board_is: t.warmth >= 0 ? "warm" : "cool", opposite: t.warmth >= 0 ? "cool blue and green" : "warm red and amber", search: t.warmth >= 0 ? "cool blue tones" : "warm amber tones" },
    { key: "saturation", lean: (t.saturation - 0.35) / 0.35, board_is: t.saturation < 0.35 ? "muted" : "vivid", opposite: t.saturation < 0.35 ? "vivid saturated colour" : "muted and monochrome", search: t.saturation < 0.35 ? "vivid saturated colour" : "muted monochrome minimal" },
  ];
  return axes.map((a) => ({ ...a, lean: Math.max(-1, Math.min(1, a.lean)) })).filter((a) => Math.abs(a.lean) >= 0.15).sort((a, b) => Math.abs(b.lean) - Math.abs(a.lean)).slice(0, 2);
}

/** How strongly an image opposes the board on one axis (0 … 1; 0 when it sits on the board's side). */
export function opposition(img: InsightImage, axis: Axis): number {
  const t = toneOf(img.palette);
  if (!t) return 0;
  const v = axis.key === "lightness" ? (t.lightness - 0.5) * 2 : axis.key === "warmth" ? t.warmth : (t.saturation - 0.35) / 0.35;
  const o = -Math.sign(axis.lean) * Math.max(-1, Math.min(1, v));
  return Math.max(0, o);
}

export function contrastPicks(candidates: InsightImage[], axes: Axis[], perAxis = 6): { axis: Axis; ids: string[] }[] {
  const used = new Set<string>();
  return axes.map((axis) => {
    const ids = candidates.map((c) => ({ id: c.id, o: opposition(c, axis) })).filter((x) => x.o >= 0.25 && !used.has(x.id)).sort((a, b) => b.o - a.o).slice(0, perAxis).map((x) => x.id);
    ids.forEach((id) => used.add(id));
    return { axis, ids };
  });
}

// ---------------------------------------------------------------------------
// C9 Recommendations: fit to the board, nudged by taste, pushed away from dismissed picks
// ---------------------------------------------------------------------------
export const RECO_MIN_BOARD = 3;
export function rankForBoard(
  candidates: InsightImage[],
  ctx: { board: number[] | null; taste: number[] | null; dismissed: number[][] },
  limit = 12,
): { id: string; score: number; fit: number; taste: number; reason: string }[] {
  if (!ctx.board) return [];
  return candidates.flatMap((c) => {
    if (!c.embedding) return [];
    const fit = cos(c.embedding, ctx.board);
    const taste = ctx.taste ? cos(c.embedding, ctx.taste) : 0;
    const penalty = ctx.dismissed.length ? Math.max(0, ...ctx.dismissed.map((d) => cos(c.embedding, d))) : 0;
    // Close to something dismissed counts against a candidate only when it is really close.
    const score = fit * 0.7 + taste * 0.3 - Math.max(0, penalty - 0.8) * 1.5;
    const reason = taste > 0.5 && fit > 0.5 ? "Fits this board and your taste" : fit > 0.5 ? "Close to this board" : "Loosely related";
    return [{ id: c.id, score, fit, taste, reason }];
  }).sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Two or three words to search open-licence stock for, from what the board is about. */
export function boardThemes(images: InsightImage[], n = 3): string[] {
  return topTerms(images, (i) => [...(i.analysis?.subjects ?? []), ...(i.analysis?.mood ?? []), ...i.tags.slice(0, 4)], n);
}

// ---------------------------------------------------------------------------
// C7 Natural-language search: parse, score, explain
// ---------------------------------------------------------------------------
export interface ParsedQuery {
  /** Words that should appear in tags or captions. */
  terms: string[];
  /** Attribute phrases to look for in the analysis (lighting, composition, mood). */
  attributes: string[];
  tone: { warmth?: "warm" | "cool"; lightness?: "dark" | "light"; saturation?: "muted" | "vivid" };
}

const SYNONYMS: Record<string, string[]> = {
  portrait: ["portrait", "face", "person", "headshot"], portraits: ["portrait", "face", "person"],
  people: ["person", "people", "portrait"], product: ["product", "bottle", "packaging", "object"],
  landscape: ["landscape", "nature", "mountain", "sea"], interior: ["interior", "room", "furniture"],
  moody: ["moody", "dark", "dramatic"], minimal: ["minimal", "clean", "simple"], texture: ["texture", "material", "surface"],
  flowers: ["flower", "floral", "botanical"], floral: ["flower", "floral", "botanical"], space: ["space", "nasa", "planet", "astronaut"],
};
const ATTRIBUTE_PHRASES = ["hard light", "soft light", "natural light", "studio light", "backlit", "golden hour", "high contrast", "low key", "high key", "close-up", "wide shot", "overhead", "flat lay", "symmetrical", "centred", "negative space", "shallow depth"];

export function parseQueryLocal(q: string): ParsedQuery {
  const lower = q.toLowerCase();
  const attributes = ATTRIBUTE_PHRASES.filter((p) => lower.includes(p) || lower.includes(p.replace("-", " ")));
  const tone: ParsedQuery["tone"] = {};
  if (/\bwarm/.test(lower)) tone.warmth = "warm";
  if (/\b(cool|cold)\b/.test(lower)) tone.warmth = "cool";
  if (/\b(dark|moody|night|low key|low-key)\b/.test(lower)) tone.lightness = "dark";
  if (/\b(light|bright|airy|high key|high-key|pale)\b/.test(lower) && !/\b(hard|soft|natural|studio) light\b/.test(lower)) tone.lightness = "light";
  if (/\b(muted|desaturated|monochrome|neutral)\b/.test(lower)) tone.saturation = "muted";
  if (/\b(vivid|saturated|colourful|colorful|bold)\b/.test(lower)) tone.saturation = "vivid";
  const toneWords = new Set(["warm", "cool", "cold", "dark", "bright", "airy", "muted", "vivid", "bold", "light", "hard", "soft"]);
  const base = words(lower).filter((w) => !STOP.has(w) && !toneWords.has(w));
  const terms = [...new Set(base.flatMap((w) => SYNONYMS[w] ?? [w, w.endsWith("s") ? w.slice(0, -1) : w]))].slice(0, 16);
  return { terms, attributes, tone };
}

export interface SearchHit {
  id: string;
  score: number;
  /** Why it matched, in the user's words: shown under the result. */
  why: string[];
}

export function scoreSearch(img: InsightImage, q: ParsedQuery, similarity: number | null): SearchHit | null {
  const why: string[] = [];
  let score = 0;
  const tags = new Set(img.tags.map((t) => t.toLowerCase()));
  const caption = (img.caption ?? "").toLowerCase();
  const tagHits = q.terms.filter((t) => tags.has(t) || [...tags].some((x) => x.includes(t)));
  if (tagHits.length) {
    score += Math.min(3, tagHits.length) * 1.2;
    why.push(`tagged ${tagHits.slice(0, 3).join(", ")}`);
  }
  const capHits = q.terms.filter((t) => !tagHits.includes(t) && caption.includes(t));
  if (capHits.length) {
    score += Math.min(3, capHits.length) * 0.8;
    why.push(`caption mentions ${capHits.slice(0, 3).join(", ")}`);
  }
  const full = textOf(img);
  const attrHits = [...q.attributes.filter((a) => full.includes(a) || full.includes(a.replace("-", " "))), ...q.terms.filter((t) => !tagHits.includes(t) && !capHits.includes(t) && full.includes(t))];
  if (attrHits.length) {
    score += Math.min(3, attrHits.length) * 1;
    why.push(`described as ${attrHits.slice(0, 3).join(", ")}`);
  }
  const tone = toneOf(img.palette);
  if (tone) {
    const toneHits: string[] = [];
    if (q.tone.warmth === "warm" && tone.warmth > 0.25) toneHits.push("warm palette");
    if (q.tone.warmth === "cool" && tone.warmth < -0.25) toneHits.push("cool palette");
    if (q.tone.lightness === "dark" && tone.lightness < 0.38) toneHits.push("dark tones");
    if (q.tone.lightness === "light" && tone.lightness > 0.62) toneHits.push("light tones");
    if (q.tone.saturation === "muted" && tone.saturation < 0.22) toneHits.push("muted colour");
    if (q.tone.saturation === "vivid" && tone.saturation > 0.45) toneHits.push("vivid colour");
    if (toneHits.length) {
      score += toneHits.length * 0.9;
      why.push(toneHits.join(", "));
    }
  }
  if (similarity !== null && similarity > 0.2) {
    score += similarity * 2;
    if (similarity > 0.28) why.push("looks like what you described");
  }
  return why.length ? { id: img.id, score, why } : null;
}

// ---------------------------------------------------------------------------
// C14 / C19 / C20: local (no-AI) text, from measured facts only
// ---------------------------------------------------------------------------
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export function localDescription(name: string, images: InsightImage[]): string {
  if (!images.length) return `${name} has no images yet.`;
  const subjects = topTerms(images, (i) => i.analysis?.subjects ?? i.tags, 3);
  const mood = topTerms(images, (i) => i.analysis?.mood ?? [], 2);
  const t = meanTone(images);
  const tone = t ? [t.lightness < 0.4 ? "dark" : t.lightness > 0.62 ? "light" : "mid-toned", t.warmth > 0.25 ? "warm" : t.warmth < -0.25 ? "cool" : "neutral", t.saturation < 0.2 ? "muted" : t.saturation > 0.45 ? "saturated" : ""].filter(Boolean) : [];
  const s1 = `${images.length} reference${images.length === 1 ? "" : "s"}${subjects.length ? ` around ${list(subjects)}` : ""}.`;
  const s2 = tone.length ? ` The palette is ${list(tone)}${mood.length ? `, and the mood reads ${list(mood)}` : ""}.` : mood.length ? ` The mood reads ${list(mood)}.` : "";
  return (s1 + s2).trim();
}

export interface Brief {
  objective: string;
  audience: string;
  idea: string;
  look: string;
  do: string[];
  do_not: string[];
  deliverables: string[];
}

export function localBrief(name: string, images: InsightImage[], notes: string[] = []): Brief {
  const subjects = topTerms(images, (i) => i.analysis?.subjects ?? i.tags, 3);
  const mood = topTerms(images, (i) => i.analysis?.mood ?? [], 3);
  const style = topTerms(images, (i) => i.analysis?.style_keywords ?? [], 4);
  const light = topTerms(images, (i) => words(i.analysis?.lighting), 3);
  const axes = boardAxes(images);
  return {
    objective: notes[0] ? `From the board's notes: ${notes[0].slice(0, 200)}` : `Not stated on the board. Add a note saying what "${name}" has to achieve.`,
    audience: "Not stated on the board. Add who this is for.",
    idea: subjects.length ? `${list(subjects)}${mood.length ? `, with a ${list(mood)} feeling` : ""}.` : "Add more analysed images to draft the idea.",
    look: localDescription(name, images),
    do: [style.length ? `Keep the ${list(style)} style` : "", light.length ? `Light: ${list(light)}` : "", ...axes.map((a) => `Stay ${a.board_is}`)].filter(Boolean).slice(0, 5),
    do_not: axes.map((a) => `Avoid ${a.opposite} images`).slice(0, 3),
    deliverables: ["Hero image", "Three supporting images", "Social crops (square and vertical)"],
  };
}

export interface Identity {
  palette: { hex: string; role: "primary" | "secondary" | "accent" | "neutral"; name: string }[];
  type_pairing: { heading: string; body: string; why: string };
  logo_direction: string;
  image_rules: string[];
  applications: { title: string; idea: string }[];
}

/** The board's most used colours, merged, with roles by share and saturation. */
export function boardPalette(images: InsightImage[], n = 5): Identity["palette"] {
  const bins = new Map<string, { hex: string; w: number; s: number; l: number }>();
  for (const img of images) {
    for (const p of img.palette ?? []) {
      let hsl: [number, number, number];
      try {
        hsl = rgbToHsl(hexToRgb(p.hex));
      } catch {
        continue;
      }
      const h = hsl[0] > 1 ? hsl[0] : hsl[0] * 360, l = hsl[2] > 1 ? hsl[2] / 100 : hsl[2];
      // Colourfulness, not raw HSL saturation (which is inflated for near-black and near-white).
      const s = (hsl[1] > 1 ? hsl[1] / 100 : hsl[1]) * (1 - Math.abs(2 * l - 1));
      const key = s < 0.12 ? `n${Math.round(l * 4)}` : `${Math.round(h / 30)}-${Math.round(l * 3)}`;
      const b = bins.get(key);
      if (!b) bins.set(key, { hex: p.hex, w: p.proportion, s, l });
      else {
        if (p.proportion > b.w / 2 && s > b.s) b.hex = p.hex;
        b.w += p.proportion;
        b.s = Math.max(b.s, s);
      }
    }
  }
  const top = [...bins.values()].sort((a, b) => b.w - a.w).slice(0, n);
  const accent = [...top].sort((a, b) => b.s - a.s)[0];
  let seenPrimary = false, seenSecondary = false;
  return top.map((b) => {
    let role: Identity["palette"][number]["role"];
    if (b.s < 0.12) role = "neutral";
    else if (!seenPrimary) {
      role = "primary";
      seenPrimary = true;
    } else if (b === accent && b.s > 0.4) role = "accent";
    else if (!seenSecondary) {
      role = "secondary";
      seenSecondary = true;
    } else role = "accent";
    const name = b.s < 0.12 ? (b.l < 0.3 ? "Ink" : b.l > 0.75 ? "Paper" : "Stone") : b.l < 0.3 ? "Deep" : b.l > 0.7 ? "Pale" : "Mid";
    return { hex: b.hex.toLowerCase(), role, name };
  });
}

export function localIdentity(name: string, images: InsightImage[]): Identity {
  const t = meanTone(images);
  const style = topTerms(images, (i) => i.analysis?.style_keywords ?? [], 3);
  const subjects = topTerms(images, (i) => i.analysis?.subjects ?? i.tags, 2);
  const classic = Boolean(t && (t.saturation < 0.3 || t.lightness < 0.4));
  return {
    palette: boardPalette(images),
    type_pairing: classic
      ? { heading: "A high-contrast serif", body: "A quiet grotesque sans", why: "The board is restrained in colour, so contrast in the letterforms carries the character." }
      : { heading: "A geometric sans, set tight", body: "A humanist sans", why: "The board is colourful, so the type stays plain and lets colour lead." },
    logo_direction: `A wordmark first: "${name}" set in the heading face, one colour, with generous spacing. ${t && t.lightness < 0.45 ? "Designed light on dark." : "Designed dark on light."} No symbol until the wordmark works at small sizes.`,
    image_rules: [
      t ? `Keep images ${t.lightness < 0.45 ? "dark" : t.lightness > 0.62 ? "light" : "mid-toned"} and ${t.warmth > 0.25 ? "warm" : t.warmth < -0.25 ? "cool" : "neutral"} in colour` : "",
      style.length ? `Style: ${list(style)}` : "",
      subjects.length ? `Lead with ${list(subjects)}` : "",
      "One subject per image, with room around it for type",
    ].filter(Boolean),
    applications: [
      { title: "Social post", idea: "A full-bleed image from the board's look with the wordmark small in a corner." },
      { title: "Packaging or label", idea: "The primary colour as the ground, the wordmark in the neutral, the accent used once." },
      { title: "Website hero", idea: "One large image, a serif headline over the quietest part of it, a single button in the accent colour." },
    ],
  };
}
