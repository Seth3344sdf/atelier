/**
 * Pure taste aggregation (no I/O) — unit tested in tests/unit/taste.test.ts.
 */
import {
  TASTE_RULES,
  deltaE,
  hexToRgb,
  labToRgb,
  rgbToHex,
  rgbToLab,
  type LAB,
  type TastePaletteEntry,
} from "@atelier/shared";

export type WeightClass = "brand" | "approved" | "inspiration" | "rejected";

export interface TasteSourceAsset {
  id: string;
  weightClass: WeightClass;
  /** Multiplier from the image's taste signals (lib/taste/weights.ts signalBoost); 1 when absent. */
  boost?: number;
  palette: { hex: string; proportion: number }[] | null;
  embedding: number[] | null;
  analysis: {
    mood?: string[];
    subjects?: string[];
    style_keywords?: string[];
    lighting?: string;
    composition?: string;
    typography_observed?: string | null;
  } | null;
}

export interface BrandKitInput {
  brand_name: string | null;
  industry: string | null;
  colors: { hex: string; name?: string; role?: string }[];
  fonts: { family: string; role?: string }[];
  do_list: string[];
  dont_list: string[];
}

export function weightOf(c: WeightClass): number {
  const w = TASTE_RULES.weights;
  return c === "brand" ? w.brandOwned : c === "approved" ? w.approvedGeneration : c === "inspiration" ? w.inspiration : 0;
}

/** An image's weight: its class weight scaled by what people did with it. */
export function assetWeight(a: Pick<TasteSourceAsset, "weightClass" | "boost">): number {
  return weightOf(a.weightClass) * (a.boost ?? 1);
}

function chroma(l: LAB) {
  return Math.hypot(l[1], l[2]);
}

/** Weighted k-means in Lab. Deterministic (farthest-point init from heaviest point). */
export function weightedKmeans(points: { lab: LAB; w: number }[], k: number, iterations = 15): { lab: LAB; w: number }[] {
  const pts = points.filter((p) => p.w > 0);
  if (pts.length === 0) return [];
  const sorted = [...pts].sort((a, b) => b.w - a.w);
  const centers: LAB[] = [sorted[0]!.lab];
  while (centers.length < k) {
    let best: LAB | null = null;
    let bestScore = 0;
    for (const p of pts) {
      const d = Math.min(...centers.map((c) => deltaE(c, p.lab)));
      const score = d * Math.sqrt(p.w);
      if (d > 6 && score > bestScore) {
        bestScore = score;
        best = p.lab;
      }
    }
    if (!best) break;
    centers.push(best);
  }
  let assign: number[] = [];
  for (let it = 0; it < iterations; it++) {
    assign = pts.map((p) => {
      let bi = 0;
      let bd = Infinity;
      centers.forEach((c, i) => {
        const d = deltaE(c, p.lab);
        if (d < bd) {
          bd = d;
          bi = i;
        }
      });
      return bi;
    });
    centers.forEach((_, ci) => {
      let L = 0, A = 0, B = 0, W = 0;
      pts.forEach((p, i) => {
        if (assign[i] === ci) {
          L += p.lab[0] * p.w;
          A += p.lab[1] * p.w;
          B += p.lab[2] * p.w;
          W += p.w;
        }
      });
      if (W > 0) centers[ci] = [L / W, A / W, B / W];
    });
  }
  return centers.map((lab, ci) => ({ lab, w: pts.reduce((s, p, i) => s + (assign[i] === ci ? p.w : 0), 0) }));
}

/**
 * Brand palette: cluster every asset swatch weighted by asset class × swatch
 * proportion, then assign roles. Brand-kit colours are pinned with their roles.
 */
export function aggregatePalette(assets: TasteSourceAsset[], kit: BrandKitInput, k = 7): TastePaletteEntry[] {
  const points: { lab: LAB; w: number }[] = [];
  for (const a of assets) {
    const w = assetWeight(a);
    for (const s of a.palette ?? []) points.push({ lab: rgbToLab(hexToRgb(s.hex)), w: w * s.proportion });
  }
  const clusters = weightedKmeans(points, k).filter((c) => c.w > 0);
  const total = clusters.reduce((s, c) => s + c.w, 0) || 1;
  const learned = clusters.map((c) => ({ hex: rgbToHex(labToRgb(c.lab)), lab: c.lab, weight: c.w / total }));

  // Pinned brand-kit colours (dedupe learned colours within ΔE 12 of them).
  const pinned = kit.colors.map((c) => ({ hex: c.hex.toLowerCase(), lab: rgbToLab(hexToRgb(c.hex)), role: c.role }));
  const rest = learned.filter((l) => pinned.every((p) => deltaE(p.lab, l.lab) > 12)).sort((a, b) => b.weight - a.weight);

  const out: TastePaletteEntry[] = [];
  const roleCount = { primary: 0, secondary: 0, accent: 0, neutral: 0 };
  for (const p of pinned) {
    const role = (["primary", "secondary", "accent", "neutral"] as const).find((r) => r === p.role) ?? (chroma(p.lab) < 12 ? "neutral" : roleCount.primary === 0 ? "primary" : "secondary");
    roleCount[role]++;
    const match = learned.find((l) => deltaE(l.lab, p.lab) <= 12);
    out.push({ hex: p.hex, role, weight: round(Math.max(match?.weight ?? 0, 0.1)) });
  }
  const chromatic = rest.filter((l) => chroma(l.lab) >= 12);
  const neutrals = rest.filter((l) => chroma(l.lab) < 12);
  // Accent = most saturated chromatic colour that is not the dominant one.
  const accentCandidate = chromatic.length > 1 ? [...chromatic.slice(1)].sort((a, b) => chroma(b.lab) - chroma(a.lab))[0] : undefined;
  for (const l of chromatic) {
    let role: TastePaletteEntry["role"];
    if (l === accentCandidate && roleCount.accent === 0) role = "accent";
    else if (roleCount.primary === 0) role = "primary";
    else if (roleCount.secondary < 2) role = "secondary";
    else if (roleCount.accent === 0) role = "accent";
    else role = "secondary";
    roleCount[role]++;
    out.push({ hex: l.hex, role, weight: round(l.weight) });
  }
  for (const l of neutrals) {
    roleCount.neutral++;
    out.push({ hex: l.hex, role: "neutral", weight: round(l.weight) });
  }
  // If everything was neutral, promote the heaviest to primary.
  if (!out.some((p) => p.role === "primary") && out.length > 0) {
    const heaviest = [...out].sort((a, b) => b.weight - a.weight)[0]!;
    heaviest.role = "primary";
  }
  const order = { primary: 0, secondary: 1, accent: 2, neutral: 3 };
  return out.sort((a, b) => order[a.role] - order[b.role] || b.weight - a.weight).slice(0, 10);
}

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}

/** Weighted frequency of terms across assets. */
export function topTerms(assets: TasteSourceAsset[], pick: (a: NonNullable<TasteSourceAsset["analysis"]>) => string[] | undefined, n: number, classes: WeightClass[] = ["brand", "approved", "inspiration"]): { term: string; weight: number }[] {
  const counts = new Map<string, number>();
  for (const a of assets) {
    if (!a.analysis || !classes.includes(a.weightClass)) continue;
    const w = a.weightClass === "rejected" ? 1 : assetWeight(a);
    for (const raw of pick(a.analysis) ?? []) {
      const t = raw.toLowerCase().trim();
      if (t) counts.set(t, (counts.get(t) ?? 0) + w);
    }
  }
  const total = [...counts.values()].reduce((s, v) => s + v, 0) || 1;
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([term, w]) => ({ term, weight: round(w / total) }));
}

export function normalizeVec(v: number[]): number[] {
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

export function cosineSim(a: number[], b: number[]): number {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i]! * (b[i] ?? 0);
    na += a[i]! * a[i]!;
    nb += (b[i] ?? 0) * (b[i] ?? 0);
  }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
}

/** Weighted mean of normalised embeddings, renormalised. */
export function weightedCentroid(assets: TasteSourceAsset[]): number[] | null {
  let acc: number[] | null = null;
  let W = 0;
  for (const a of assets) {
    const w = assetWeight(a);
    if (!a.embedding || w <= 0) continue;
    const v = normalizeVec(a.embedding);
    acc ??= new Array(v.length).fill(0);
    for (let i = 0; i < v.length; i++) acc[i]! += v[i]! * w;
    W += w;
  }
  return acc && W > 0 ? normalizeVec(acc) : null;
}

/**
 * Representative + diverse references (maximal marginal relevance):
 * relevance = similarity to centroid × class weight boost, penalised by
 * similarity to already-picked references.
 */
export function selectReferences(assets: TasteSourceAsset[], centroid: number[] | null, opts: { min?: number; max?: number; lambda?: number } = {}): string[] {
  const min = opts.min ?? TASTE_RULES.referenceMin;
  const max = opts.max ?? TASTE_RULES.referenceMax;
  const lambda = opts.lambda ?? 0.5;
  const pool = assets.filter((a) => a.embedding && weightOf(a.weightClass) > 0);
  if (!centroid || pool.length === 0) return assets.filter((a) => weightOf(a.weightClass) > 0).slice(0, max).map((a) => a.id);
  const target = Math.min(pool.length, Math.max(min, Math.min(max, Math.round(pool.length * 0.35))));
  const rel = new Map(pool.map((a) => [a.id, cosineSim(a.embedding!, centroid) + (assetWeight(a) - 1) * 0.05]));
  const picked: TasteSourceAsset[] = [];
  const remaining = [...pool];
  while (picked.length < target && remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    remaining.forEach((a, i) => {
      const redundancy = picked.length ? Math.max(...picked.map((p) => cosineSim(a.embedding!, p.embedding!))) : 0;
      const score = lambda * rel.get(a.id)! - (1 - lambda) * redundancy;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    });
    picked.push(remaining.splice(bestIdx, 1)[0]!);
  }
  return picked.map((a) => a.id);
}

export interface AggregatedTaste {
  palette: TastePaletteEntry[];
  mood: { term: string; weight: number }[];
  subjects: { term: string; weight: number }[];
  styleKeywords: { term: string; weight: number }[];
  lighting: { term: string; weight: number }[];
  composition: { term: string; weight: number }[];
  typography: { fonts: { family: string; role?: string }[]; observed: string[] };
  rejectedPatterns: string[];
  centroid: number[] | null;
  referenceIds: string[];
  sourceCount: number;
}

export function aggregateTaste(assets: TasteSourceAsset[], kit: BrandKitInput): AggregatedTaste {
  const positive = assets.filter((a) => a.weightClass !== "rejected");
  const centroid = weightedCentroid(positive);
  const rejected = topTerms(assets, (x) => [...(x.style_keywords ?? []), ...(x.mood ?? [])], 6, ["rejected"]).map((t) => t.term);
  const positiveKw = new Set(topTerms(positive, (x) => x.style_keywords, 12).map((t) => t.term));
  const moodAll = topTerms(positive, (x) => x.mood, 8);
  // A term can't be both "the brand" and "avoid": strong positive terms win,
  // weaker positive moods that are characteristic of rejections are dropped.
  const strong = new Set([...positiveKw, ...moodAll.slice(0, 5).map((t) => t.term)]);
  const rejectedPatterns = rejected.filter((t) => !strong.has(t));
  const rejectedSet = new Set(rejectedPatterns);
  return {
    palette: aggregatePalette(positive, kit),
    mood: moodAll.filter((t) => !rejectedSet.has(t.term)),
    subjects: topTerms(positive, (x) => x.subjects, 8),
    styleKeywords: topTerms(positive, (x) => x.style_keywords, 12),
    lighting: topTerms(positive, (x) => (x.lighting ? [x.lighting] : []), 3),
    composition: topTerms(positive, (x) => (x.composition ? [x.composition] : []), 3),
    typography: {
      fonts: kit.fonts,
      observed: topTerms(positive, (x) => (x.typography_observed ? [x.typography_observed] : []), 3).map((t) => t.term),
    },
    // Only patterns that are characteristic of rejections, not of the brand itself.
    rejectedPatterns,
    centroid,
    referenceIds: selectReferences(positive, centroid),
    sourceCount: positive.length,
  };
}

/** Should a rebuild run? First at ≥15 assets, then every 10 new assets or on new feedback. */
export function shouldRebuild(opts: { assetCount: number; lastSourceCount: number | null; newFeedbackSinceLast: number; force?: boolean }): boolean {
  if (opts.force) return opts.assetCount > 0;
  if (opts.assetCount < TASTE_RULES.minAssetsForFirstBuild) return false;
  if (opts.lastSourceCount === null) return true;
  if (opts.newFeedbackSinceLast > 0) return true;
  return opts.assetCount - opts.lastSourceCount >= TASTE_RULES.rebuildEveryNewAssets;
}
