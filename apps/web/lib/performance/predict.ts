/**
 * Likely performance of an image, as a range (pure). Off until the workspace has enough evidence:
 *   - at least 8 creatives linked to images, each with 1,000+ impressions, and
 *   - at least 100 conversions across them.
 * Then: the CTR range (lowest to highest) of up to 5 linked creatives whose images are most similar
 * to this one, with how many creatives and impressions it rests on. Never a single number.
 * A past creative only counts as similar at cosine 0.5 or more (the point the brand-match score
 * treats as "unrelated"), and at least 3 are needed; otherwise there is no estimate for that image.
 */
export const PREDICT = { minCreatives: 8, minImpressionsEach: 1000, minConversions: 100, neighbours: 5, minNeighbours: 3, minSimilarity: 0.5 } as const;

export interface EvidenceCreative {
  creative_id: string;
  name: string;
  embedding: number[] | null;
  impressions: number;
  clicks: number;
  conversions: number;
}

export interface Readiness {
  ready: boolean;
  creatives: { have: number; need: number };
  conversions: { have: number; need: number };
}

export function eligible(cs: EvidenceCreative[]): EvidenceCreative[] {
  return cs.filter((c) => c.embedding && c.impressions >= PREDICT.minImpressionsEach);
}

export function readiness(cs: EvidenceCreative[]): Readiness {
  const ok = eligible(cs);
  const conv = Math.round(ok.reduce((s, c) => s + c.conversions, 0));
  return {
    ready: ok.length >= PREDICT.minCreatives && conv >= PREDICT.minConversions,
    creatives: { have: ok.length, need: PREDICT.minCreatives },
    conversions: { have: conv, need: PREDICT.minConversions },
  };
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

export interface Prediction {
  ctr: { low: number; high: number };
  cvr: { low: number; high: number } | null;
  based_on: { creatives: number; impressions: number; clicks: number };
  neighbours: { creative_id: string; name: string; similarity: number; ctr: number }[];
}

export function predictRange(target: number[], cs: EvidenceCreative[], excludeId?: string): Prediction | null {
  if (!readiness(cs).ready) return null;
  const near = eligible(cs)
    .filter((c) => c.creative_id !== excludeId)
    .map((c) => ({ c, similarity: cosine(target, c.embedding!) }))
    .filter((n) => n.similarity >= PREDICT.minSimilarity)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, PREDICT.neighbours);
  if (near.length < PREDICT.minNeighbours) return null;
  const ctrs = near.map((n) => n.c.clicks / n.c.impressions);
  const cvrs = near.filter((n) => n.c.clicks >= 50).map((n) => n.c.conversions / n.c.clicks);
  return {
    ctr: { low: Math.min(...ctrs), high: Math.max(...ctrs) },
    cvr: cvrs.length >= 3 ? { low: Math.min(...cvrs), high: Math.max(...cvrs) } : null,
    based_on: { creatives: near.length, impressions: near.reduce((s, n) => s + n.c.impressions, 0), clicks: near.reduce((s, n) => s + n.c.clicks, 0) },
    neighbours: near.map((n, i) => ({ creative_id: n.c.creative_id, name: n.c.name, similarity: Math.round(n.similarity * 1000) / 1000, ctr: ctrs[i]! })),
  };
}
