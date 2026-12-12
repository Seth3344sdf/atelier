/**
 * Turns a Taste DNA result into the first version of a personal taste profile: pure, no I/O.
 * The profile is text and numbers derived from the person's own picks (palette, rules, a brief).
 */
import type { TastePaletteEntry } from "@atelier/shared";
import type { TasteDimensions } from "../taste/model";
import { AXIS_INFO, type AxisKey } from "./axes";
import { TYPE_PAIRINGS, leadingAxes, type AxisScore, type PaletteColour } from "./profile";

export interface SeedVersion {
  palette: TastePaletteEntry[];
  mood: { term: string; weight: number }[];
  composition: { rules: string[] };
  lighting: { rules: string[] };
  typography: { fonts: { family: string; role: string }[] };
  style_brief: string;
  negative_brief: string;
  dimensions: TasteDimensions;
  change_note: string;
}

const ROLE: Record<PaletteColour["role"], TastePaletteEntry["role"]> = {
  Ground: "primary", Primary: "primary", Secondary: "secondary", Accent: "accent", Highlight: "neutral", Shadow: "neutral",
};

export function seedFromResult(result: { name: string; description: string; source: "claude" | "local"; scores: AxisScore[]; palette: PaletteColour[]; type: string; answered: number }): SeedVersion {
  const lead = leadingAxes(result.scores);
  const pole = (s: AxisScore) => (s.value >= 0 ? AXIS_INFO[s.axis].high : AXIS_INFO[s.axis].low);
  const opposite = (s: AxisScore) => (s.value >= 0 ? AXIS_INFO[s.axis].low : AXIS_INFO[s.axis].high);
  const ruleFor = (axes: AxisKey[]) => lead.filter((s) => axes.includes(s.axis)).map((s) => pole(s).rule);
  const pairing = TYPE_PAIRINGS.find((p) => p.id === result.type) ?? TYPE_PAIRINGS[0]!;
  const hexes = result.palette.map((p) => p.hex).join(", ");
  const colorRules = [...ruleFor(["warmth", "chroma"]), ...(hexes ? [`Keep to this palette: ${hexes}`] : [])];
  const lightRules = ruleFor(["light"]);
  const compositionRules = ruleFor(["ornament", "form", "energy"]);
  const textureRules = ruleFor(["era", "ornament"]);
  const emotionRules = ruleFor(["energy"]);
  const typeRule = `Headlines in ${pairing.headline.family}, text in ${pairing.body.family}`;
  const summary = (rules: string[], none: string) => (rules.length ? rules.join(". ") + "." : none);
  const none = "No clear lean in the quiz yet.";
  const dimensions: TasteDimensions = {
    color: { summary: summary(colorRules.slice(0, 2), none), rules: colorRules },
    lighting: { summary: summary(lightRules, none), rules: lightRules },
    composition: { summary: summary(compositionRules, none), rules: compositionRules },
    typography: { summary: `${typeRule}.`, rules: [typeRule] },
    texture: { summary: summary(textureRules, none), rules: textureRules },
    emotion: { summary: summary(emotionRules, none), rules: emotionRules },
    source: result.source,
    built_at: new Date().toISOString(),
  };
  const strong = lead.filter((s) => s.lean === "clear");
  return {
    palette: result.palette.map((p) => ({ hex: p.hex, weight: Math.min(1, Math.max(0.05, p.weight)), role: ROLE[p.role] })),
    mood: lead.slice(0, 5).map((s) => ({ term: pole(s).adjectives[0].toLowerCase(), weight: Math.round(Math.abs(s.value) * 100) / 100 })),
    composition: { rules: compositionRules },
    lighting: { rules: lightRules },
    typography: { fonts: [{ family: pairing.headline.family, role: "headline" }, { family: pairing.body.family, role: "body" }] },
    style_brief: [`${result.name}.`, result.description, ...lead.map((s) => `${pole(s).rule}.`)].join(" ").slice(0, 2900),
    negative_brief: strong.length ? `Avoid: ${strong.map((s) => opposite(s).phrase).join("; ")}.` : "",
    dimensions,
    change_note: `Seeded from the taste quiz (${result.answered} comparison${result.answered === 1 ? "" : "s"})`,
  };
}
