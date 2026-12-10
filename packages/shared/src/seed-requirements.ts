/** Minimum seed for a good taste profile (cold-start config). */
export const SEED_REQUIREMENTS = {
  inspiration: 20,
  pastWork: 10,
  productPhotos: 5,
  logo: 1,
  colors: 1,
  fonts: 1,
  neverExamples: 3,
} as const;

/** Taste rebuild thresholds. */
export const TASTE_RULES = {
  minAssetsForFirstBuild: 15,
  rebuildEveryNewAssets: 10,
  referenceMin: 8,
  referenceMax: 14,
  weights: { brandOwned: 2, approvedGeneration: 1.5, inspiration: 1 },
  briefMinWords: 120,
  briefMaxWords: 200,
  brandMatchThreshold: 0.6,
} as const;

export interface SeedCounts {
  inspiration: number;
  pastWork: number;
  productPhotos: number;
  logo: number;
  colors: number;
  fonts: number;
  neverExamples: number;
}

export interface SeedMeter {
  percent: number;
  items: { key: keyof SeedCounts; label: string; have: number; need: number; done: boolean }[];
}

const LABELS: Record<keyof SeedCounts, string> = {
  inspiration: "Inspiration images",
  pastWork: "Past posts / ads",
  productPhotos: "Product photos",
  logo: "Logo",
  colors: "Brand colours",
  fonts: "Brand fonts",
  neverExamples: "“Never do this” examples",
};

export function seedMeter(c: SeedCounts): SeedMeter {
  const keys = Object.keys(SEED_REQUIREMENTS) as (keyof SeedCounts)[];
  const items = keys.map((key) => {
    const need = SEED_REQUIREMENTS[key];
    const have = c[key];
    return { key, label: LABELS[key], have, need, done: have >= need };
  });
  const totalNeed = items.reduce((s, i) => s + i.need, 0);
  const totalHave = items.reduce((s, i) => s + Math.min(i.have, i.need), 0);
  return { percent: Math.round((totalHave / totalNeed) * 100), items };
}
