/**
 * Taste DNA vocabulary: the seven axes every quiz image is labelled on, and the words used for
 * each end. No I/O; safe to import from client components.
 *
 * An axis value runs from -1 (the `low` pole) to +1 (the `high` pole). The words describe pictures,
 * never people: a profile says what someone chose, not what they are like.
 */

export const AXES = ["warmth", "ornament", "form", "era", "light", "chroma", "energy"] as const;
export type AxisKey = (typeof AXES)[number];
export type AxisVector = Record<AxisKey, number>;

export const DOMAINS = ["fashion", "interiors", "photography", "graphic", "nature", "objects"] as const;
export type Domain = (typeof DOMAINS)[number];

export const DOMAIN_LABEL: Record<Domain, string> = {
  fashion: "fashion",
  interiors: "interiors",
  photography: "photography",
  graphic: "graphic design",
  nature: "nature",
  objects: "objects",
};

export interface Pole {
  /** Short label for the end of a bar: "Cool". */
  label: string;
  /** Adjectives for names: specific, visual. */
  adjectives: [string, string, string];
  /** Nouns for names. */
  nouns: [string, string];
  /** A phrase that finishes "You keep choosing …". */
  phrase: string;
  /** A rule for image generation when this pole leads. */
  rule: string;
}

export const AXIS_INFO: Record<AxisKey, { name: string; low: Pole; high: Pole }> = {
  warmth: {
    name: "Temperature",
    low: {
      label: "Cool",
      adjectives: ["Slate", "Glacier", "Blue-hour"],
      nouns: ["North", "Water"],
      phrase: "cool greys, blues and silvery light",
      rule: "Cool colour temperature: slate, blue-grey and silver; no orange cast",
    },
    high: {
      label: "Warm",
      adjectives: ["Amber", "Ochre", "Sunlit"],
      nouns: ["Clay", "Ember"],
      phrase: "warm ochres, ambers and reds",
      rule: "Warm colour temperature: ochre, amber and terracotta; no blue cast",
    },
  },
  ornament: {
    name: "Detail",
    low: {
      label: "Minimal",
      adjectives: ["Spare", "Quiet", "Bare"],
      nouns: ["Room", "Line"],
      phrase: "bare surfaces and a lot of empty space",
      rule: "Minimal: few elements, generous empty space, plain surfaces",
    },
    high: {
      label: "Ornate",
      adjectives: ["Gilded", "Brocade", "Ornamented"],
      nouns: ["Salon", "Ornament"],
      phrase: "pattern, decoration and dense detail",
      rule: "Ornate: rich pattern, decoration and layered detail",
    },
  },
  form: {
    name: "Shape",
    low: {
      label: "Organic",
      adjectives: ["Botanical", "Tidal", "Hand-drawn"],
      nouns: ["Garden", "Herbarium"],
      phrase: "curves, plants and hand-made lines",
      rule: "Organic forms: curves, natural shapes, hand-made irregularity",
    },
    high: {
      label: "Geometric",
      adjectives: ["Gridded", "Angular", "Constructed"],
      nouns: ["Grid", "Plan"],
      phrase: "straight edges, grids and constructed shapes",
      rule: "Geometric forms: straight edges, grids, clear constructed shapes",
    },
  },
  era: {
    name: "Time",
    low: {
      label: "Archival",
      adjectives: ["Archival", "Antique", "Museum"],
      nouns: ["Archive", "Plate"],
      phrase: "old prints, paintings and museum pieces",
      rule: "Archival feel: aged paper, print grain, historical materials",
    },
    high: {
      label: "Futuristic",
      adjectives: ["Orbital", "Chrome", "Future"],
      nouns: ["Orbit", "Signal"],
      phrase: "space-age machines, new materials and clean engineering",
      rule: "Futuristic feel: engineered surfaces, metal and glass, space-age clarity",
    },
  },
  light: {
    name: "Light",
    low: {
      label: "Soft light",
      adjectives: ["Diffuse", "Hazy", "Soft-lit"],
      nouns: ["Haze", "Dawn"],
      phrase: "soft, diffused light with gentle shadows",
      rule: "Soft diffused light, low contrast, gentle shadow edges",
    },
    high: {
      label: "Hard light",
      adjectives: ["High-contrast", "Sharp", "Spotlit"],
      nouns: ["Noon", "Edge"],
      phrase: "hard light, deep blacks and crisp edges",
      rule: "Hard directional light, deep shadows, crisp edges",
    },
  },
  chroma: {
    name: "Colour",
    low: {
      label: "Muted",
      adjectives: ["Dusty", "Tonal", "Faded"],
      nouns: ["Dust", "Linen"],
      phrase: "muted, tonal colour close to grey",
      rule: "Muted tonal colour, low saturation",
    },
    high: {
      label: "Saturated",
      adjectives: ["Vivid", "Pigment", "Lacquer"],
      nouns: ["Pigment", "Enamel"],
      phrase: "strong, saturated colour",
      rule: "Saturated colour used with confidence",
    },
  },
  energy: {
    name: "Movement",
    low: {
      label: "Calm",
      adjectives: ["Still", "Slow", "Hushed"],
      nouns: ["Stillness", "Interval"],
      phrase: "still, balanced compositions",
      rule: "Calm, balanced composition with a single resting point",
    },
    high: {
      label: "Energetic",
      adjectives: ["Kinetic", "Rhythmic", "Bold"],
      nouns: ["Rhythm", "Parade"],
      phrase: "busy, rhythmic compositions full of movement",
      rule: "Energetic composition: diagonals, repetition and movement",
    },
  },
};

export const zeroVector = (): AxisVector => ({ warmth: 0, ornament: 0, form: 0, era: 0, light: 0, chroma: 0, energy: 0 });

export const clamp = (v: number, lo = -1, hi = 1) => Math.min(hi, Math.max(lo, v));

/** One image of the quiz set, as stored in public/quiz/manifest.json. */
export interface QuizImage {
  id: string;
  /** Public path, e.g. /quiz/q-001.jpg */
  src: string;
  /** A 720px copy for the quiz itself. */
  small: string;
  width: number;
  height: number;
  domain: Domain;
  title: string;
  creator: string;
  year: string;
  /** "Public domain" or "CC0". */
  license: string;
  /** The file's page on Wikimedia Commons. */
  page: string;
  original: string;
  axes: AxisVector;
  /** Measured from the pixels: up to 6 colours with their share of the image. */
  palette: { hex: string; proportion: number }[];
  alt: string;
}

/** Deterministic random numbers from a seed (mulberry32), so pair selection can be replayed and tested. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
