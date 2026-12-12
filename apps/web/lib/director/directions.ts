/**
 * Creative directions: the local templates, the fit score, the reasons and "what would change the
 * recommendation". Pure and deterministic; unit tested in tests/unit/director-directions.test.ts.
 *
 * How a direction is scored against a taste profile (E2, E3):
 *   1. Every rule of the profile is sorted into followed, departed or not addressed. A rule is
 *      followed when the direction cites it (only exact rules of the profile count) or when
 *      `compareTastes` finds the direction agreeing with it; departed when the direction says it
 *      steps away from it or `compareTastes` finds a contradiction. Departed wins a tie.
 *   2. base = 100 x (followed + 0.5 x not addressed) / (followed + not addressed + 1.5 x departed)
 *   3. Past decisions move the score by at most HISTORY_SWING points, and only once the workspace
 *      has MIN_DECISIONS_FOR_HISTORY of them: (share of approved images that share the direction's
 *      vocabulary) minus (the same share of rejected images).
 *   4. Below MIN_RULES_FOR_SCORE rules there is no score.
 */
import type { TastePaletteEntry } from "@atelier/shared";
import { compareTastes, type ComparableTaste, type TasteComparison } from "../taste/compare";
import { DIMENSIONS, DIMENSION_LABEL, type DimensionKey, type TasteDimensions } from "../taste/model";
import { AXES, axisSides, isNegativeRule, sentenceList, sharedTokens, tokenSet, tokens, type Axis } from "../taste/text";
import {
  HIGH_CONFIDENCE, HISTORY_SWING, MIN_DECISIONS_FOR_HISTORY, MIN_RULES_FOR_SCORE,
  type Confidence, type Departure, type DirectionContent, type DirectionFit, type DirectionKind, type DisagreementPoint, type FitReasonLine, type Recommendation, type Shot,
} from "./model";

export interface DirectorTaste extends ComparableTaste {
  /** Reference images of the profile that may be shown (owned or generated), for "tied to a reference image". */
  references?: { id: string; caption: string }[];
}

export interface HistoryImage {
  decision: "approved" | "rejected";
  terms: string[];
}

export interface ProfileRule {
  dimension: DimensionKey;
  text: string;
}

const key = (s: string) => s.trim().toLowerCase();
const emptyDimensions = (): TasteDimensions => ({
  color: { summary: "", rules: [] }, lighting: { summary: "", rules: [] }, composition: { summary: "", rules: [] },
  typography: { summary: "", rules: [] }, texture: { summary: "", rules: [] }, emotion: { summary: "", rules: [] }, source: "local",
});

export function rulesOf(taste: Pick<ComparableTaste, "dimensions">): ProfileRule[] {
  const d = taste.dimensions;
  return d ? DIMENSIONS.flatMap((dimension) => d[dimension].rules.map((text) => ({ dimension, text }))) : [];
}

/** Everything a direction says, statement by statement. */
export function directionPieces(c: Pick<DirectionContent, "name" | "idea" | "look" | "palette_use" | "recommendations" | "departs">): string[] {
  const recs = [...c.recommendations.composition, ...c.recommendations.materials, ...c.recommendations.lighting, ...c.recommendations.environments].map((r) => r.text);
  return [c.name, c.idea, c.look, c.palette_use, ...recs, ...c.departs.map((d) => d.instead)];
}

/** Everything a direction says, as one text. */
export function directionText(c: Pick<DirectionContent, "name" | "idea" | "look" | "palette_use" | "recommendations" | "departs">): string {
  return directionPieces(c).join(". ");
}

/** A direction in the shape `compareTastes` compares: its statements sorted into the six dimensions. */
export function directionAsTaste(c: DirectionContent, taste: ComparableTaste): ComparableTaste {
  const d = emptyDimensions();
  const profile = rulesOf(taste);
  const byKey = new Map(profile.map((r) => [key(r.text), r]));
  const add = (dim: DimensionKey, text: string) => {
    if (text.trim().length >= 3 && d[dim].rules.length < 10 && !d[dim].rules.includes(text)) d[dim].rules.push(text.slice(0, 240));
  };
  // Only the direction's own statements go in. Rules it cites as followed are counted directly by scoreDirection:
  // copying them here would make the profile's rules about different subjects contradict each other.
  for (const x of c.departs) {
    const r = byKey.get(key(x.rule));
    add(r?.dimension ?? "composition", x.instead);
  }
  add("color", c.palette_use);
  for (const r of c.recommendations.lighting) add("lighting", r.text);
  for (const r of c.recommendations.composition) add("composition", r.text);
  for (const r of c.recommendations.materials) add("texture", r.text);
  add("emotion", c.idea);
  const hexes = new Set(c.palette_hexes.map((h) => h.toLowerCase()));
  const palette: TastePaletteEntry[] = taste.palette.filter((p) => hexes.has(p.hex.toLowerCase()));
  return { name: c.name, palette, dimensions: d };
}

function confidenceOf(rules: number, decisions: number): Confidence {
  if (rules >= HIGH_CONFIDENCE.rules && decisions >= HIGH_CONFIDENCE.decisions) return "high";
  if (rules >= MIN_RULES_FOR_SCORE + 1) return "medium";
  return "low";
}

/** Score one direction against a profile. `ignore` leaves rules out (used to ask "what if this rule were dropped"). */
/** An image "shares a direction's vocabulary" when at least this many of its describing words appear in the direction. */
export const SHARED_TERMS = 3;

export function scoreDirection(c: DirectionContent, taste: ComparableTaste, history: HistoryImage[] = [], ignore: Set<string> = new Set()): DirectionFit {
  const profile = rulesOf(taste).filter((r) => !ignore.has(key(r.text)));
  const scoped: ComparableTaste = ignore.size && taste.dimensions
    ? { ...taste, dimensions: { ...taste.dimensions, ...Object.fromEntries(DIMENSIONS.map((d) => [d, { ...taste.dimensions![d], rules: taste.dimensions![d].rules.filter((r) => !ignore.has(key(r))) }])) } as TasteDimensions }
    : taste;
  const byKey = new Map(profile.map((r) => [key(r.text), r]));
  const followed = new Map<string, ProfileRule>();
  const departed = new Map<string, ProfileRule & { instead: string }>();
  for (const x of c.departs) {
    const r = byKey.get(key(x.rule));
    if (r) departed.set(key(r.text), { ...r, instead: x.instead });
  }
  for (const f of c.follows) {
    const r = byKey.get(key(f));
    if (r && !departed.has(key(r.text))) followed.set(key(r.text), r);
  }
  let cmp: TasteComparison | null = null;
  if (profile.length || taste.palette.length) {
    cmp = compareTastes(scoped, directionAsTaste(c, scoped));
    for (const d of DIMENSIONS) {
      for (const x of cmp.dimensions[d].disagreements) {
        const r = byKey.get(key(x.a));
        // A rule the direction cites as kept is overruled only by a clear prohibition clash ("never X" against "X"),
        // not by two positive statements that merely sit on opposite sides of an axis.
        if (r && followed.has(key(r.text)) && isNegativeRule(x.a) === isNegativeRule(x.b)) continue;
        if (r && !departed.has(key(r.text))) {
          departed.set(key(r.text), { ...r, instead: x.b });
          followed.delete(key(r.text));
        }
      }
      for (const x of cmp.dimensions[d].agreements) {
        const r = byKey.get(key(x.a));
        if (r && !departed.has(key(r.text))) followed.set(key(r.text), r);
      }
    }
  }
  const n = profile.length;
  const F = followed.size;
  const D = departed.size;
  const U = Math.max(0, n - F - D);

  const approved = history.filter((h) => h.decision === "approved");
  const rejected = history.filter((h) => h.decision === "rejected");
  const words = tokenSet(directionText(c));
  const hit = (h: HistoryImage) => sharedTokens(h.terms.flatMap((t) => tokens(t)), words);
  const aHits = approved.map(hit).filter((s) => s.length >= SHARED_TERMS);
  const rHits = rejected.map(hit).filter((s) => s.length >= SHARED_TERMS);
  const counted = history.length >= MIN_DECISIONS_FOR_HISTORY;
  const lean = (approved.length ? aHits.length / approved.length : 0) - (rejected.length ? rHits.length / rejected.length : 0);
  const historyPoints = counted ? Math.round(lean * HISTORY_SWING) : 0;

  const base = F + U + 1.5 * D > 0 ? (100 * (F + 0.5 * U)) / (F + U + 1.5 * D) : 0;
  const score = n >= MIN_RULES_FOR_SCORE ? Math.max(0, Math.min(100, Math.round(base + historyPoints))) : null;

  const reasons: FitReasonLine[] = [];
  for (const r of [...followed.values()].slice(0, 3)) {
    reasons.push({ kind: "follows", rule: r.text, dimension: r.dimension, text: `Keeps your ${DIMENSION_LABEL[r.dimension].toLowerCase()} rule: “${r.text}”` });
  }
  for (const r of [...departed.values()].slice(0, 3)) {
    reasons.push({ kind: "departs", rule: r.text, dimension: r.dimension, text: `Steps away from your ${DIMENSION_LABEL[r.dimension].toLowerCase()} rule “${r.text}”: ${r.instead}` });
  }
  if (cmp?.sharedColours.length) {
    reasons.push({ kind: "colour", text: `Uses ${cmp.sharedColours.length} of the ${taste.palette.length} palette colours (${cmp.sharedColours.slice(0, 4).map((s) => s.a).join(", ")}).` });
  }
  if (history.length > 0) {
    const vocab = [...new Set(aHits.flat())].slice(0, 4);
    reasons.push({
      kind: "history",
      n: history.length,
      text: counted
        ? `${aHits.length} of ${approved.length} approved images share this direction's vocabulary${vocab.length ? ` (${sentenceList(vocab)})` : ""}; ${rHits.length} of ${rejected.length} rejected ones do. That moves the score by ${historyPoints >= 0 ? "+" : ""}${historyPoints}.`
        : `Past decisions are not counted yet: ${history.length} of the ${MIN_DECISIONS_FOR_HISTORY} needed.`,
    });
  }
  return {
    score,
    confidence: confidenceOf(n, history.length),
    reasons,
    would_change: [],
    basis: { rules: n, followed: F, departed: D, approvals: approved.length, rejections: rejected.length, overlap_percent: cmp?.percent ?? null, history_points: historyPoints },
  };
}

/**
 * Score a set of directions, mark the recommendation (the highest score; the earlier one on a tie)
 * and say what would change it. Returns -1 as the recommended index when nothing can be scored.
 */
export function rankDirections(list: DirectionContent[], taste: ComparableTaste, history: HistoryImage[] = []): { fits: DirectionFit[]; recommended: number } {
  const fits = list.map((c) => scoreDirection(c, taste, history));
  let best = -1;
  fits.forEach((f, i) => {
    if (f.score !== null && (best < 0 || f.score > fits[best]!.score!)) best = i;
  });
  if (best < 0) {
    for (const f of fits) f.would_change = [`There is no recommendation yet: ${taste.name} has ${f.basis.rules} rule${f.basis.rules === 1 ? "" : "s"} and a score needs ${MIN_RULES_FOR_SCORE}. Add rules on the Brand page, or let the profile learn from more images.`];
    return { fits, recommended: -1 };
  }
  const top = fits[best]!;
  const lines: string[] = [];
  list.forEach((c, i) => {
    if (i === best || fits[i]!.score === null) return;
    const gap = top.score! - fits[i]!.score!;
    const candidates = c.departs.map((d) => d.rule).filter((r) => rulesOf(taste).some((p) => key(p.text) === key(r)));
    let found: string | null = null;
    for (const rule of candidates) {
      const without = new Set([key(rule)]);
      const a = scoreDirection(list[best]!, taste, history, without).score;
      const b = scoreDirection(c, taste, history, without).score;
      if (a !== null && b !== null && b > a) {
        found = rule;
        break;
      }
    }
    if (found) lines.push(`“${c.name}” would be recommended instead if you dropped the rule “${found}”.`);
    else if (candidates.length) lines.push(`“${c.name}” is ${gap} point${gap === 1 ? "" : "s"} behind. Dropping ${candidates.length === 1 ? "the one rule" : `any one of the ${candidates.length} rules`} it steps away from would not be enough to change the recommendation.`);
    else lines.push(`“${c.name}” is ${gap} point${gap === 1 ? "" : "s"} behind and breaks no rule outright: a few approvals of images in that vein would close the gap.`);
  });
  if (history.length < MIN_DECISIONS_FOR_HISTORY) lines.push(`Past approvals and rejections are not counted yet (${history.length} of ${MIN_DECISIONS_FOR_HISTORY}). Once they are, they can move a score by up to ${HISTORY_SWING} points.`);
  lines.push(`A different taste profile would be scored against its own rules and may recommend a different direction.`);
  top.would_change = lines.slice(0, 4);
  return { fits, recommended: best };
}

// ---------------------------------------------------------------------------
// Photography settings to start from (E11)
// ---------------------------------------------------------------------------

/** Lens, aperture, light and time of day from the qualities a text asks for. Starting points, not measurements. */
export function settingsFor(text: string, role: "hero" | "detail" | "context"): Pick<Shot, "lens" | "aperture" | "light_setup" | "time_of_day"> {
  const sides = new Map(axisSides(text).map((s) => [s.axis.key, s.side]));
  const hard = sides.get("light") === "b";
  const dark = sides.get("key") === "a";
  const warm = sides.get("temperature");
  const lens = role === "detail" ? "90 to 105mm macro" : role === "context" ? (sides.get("distance") === "a" ? "50mm" : "28 to 35mm") : sides.get("distance") === "b" ? "35mm" : "50 to 85mm";
  const aperture = role === "detail" ? "f/5.6 to f/8, focus on the leading edge" : role === "context" ? "f/4 to f/5.6" : dark ? "f/2.8 to f/4, exposed for the highlights" : "f/5.6 to f/8";
  const light_setup = hard
    ? "One bare, hard source high and to one side; no fill, let the shadows fall with a clean edge"
    : dark
      ? "One soft source from the side, flagged so the background falls off; no fill"
      : "One large diffused source (a window or a 120cm softbox) at 45 degrees, white card opposite for fill";
  const time_of_day = warm === "a" ? "Late afternoon, low sun" : warm === "b" ? "Overcast midday or early blue hour" : dark ? "Evening, or a blacked-out room" : "Mid-morning";
  return { lens, aperture, light_setup, time_of_day };
}

// ---------------------------------------------------------------------------
// Local directions (no Claude): templated from the profile's rules
// ---------------------------------------------------------------------------

const opposite = (axis: Axis, side: "a" | "b") => (side === "a" ? axis.b[0]! : axis.a[0]!);

/** Rules of the profile that sit on one side of an axis, so a direction can step to the other side. */
export function flippableRules(taste: ComparableTaste): { rule: ProfileRule; axis: Axis; from: string; to: string }[] {
  const out: { rule: ProfileRule; axis: Axis; from: string; to: string }[] = [];
  const seen = new Set<string>();
  for (const rule of rulesOf(taste)) {
    if (isNegativeRule(rule.text)) continue;
    for (const s of axisSides(rule.text)) {
      if (seen.has(s.axis.key)) continue;
      seen.add(s.axis.key);
      out.push({ rule, axis: s.axis, from: s.term, to: opposite(s.axis, s.side) });
    }
  }
  return out;
}

const GENERIC_FLIPS: { dimension: DimensionKey; label: string; instead: string }[] = [
  { dimension: "composition", label: "framing", instead: "Frame wider than usual and let the setting carry half the picture" },
  { dimension: "lighting", label: "light", instead: "Use one hard, direct source instead of the usual light" },
  { dimension: "color", label: "colour", instead: "Add one saturated accent colour that is not in the palette" },
  { dimension: "texture", label: "finish", instead: "Swap the usual surfaces for a glossy, reflective one" },
];

function rec(text: string, rule: ProfileRule | null, asset?: { id: string } | null): Recommendation {
  return { text, rule: rule?.text ?? null, dimension: rule?.dimension ?? null, asset_id: rule ? null : asset?.id ?? null };
}

const NAMES: Record<DirectionKind, string[]> = {
  aligned: ["Home ground", "House style", "The familiar room", "As ever"],
  variation: ["One step out", "A change of light", "Half a turn", "Near neighbour"],
  experimental: ["The far side", "Against the grain", "Off the map", "Opposite number"],
};

/**
 * One templated direction. `offset` rotates which rules are flipped and which name is used, so
 * "three more" and "push further" give something different without Claude.
 */
export function localDirection(brief: string, taste: DirectorTaste, kind: DirectionKind, offset = 0, pushFrom?: DirectionContent | null): DirectionContent {
  const rules = rulesOf(taste);
  const subject = brief.trim().replace(/\s+/g, " ").replace(/[.!?]+$/, "").slice(0, 160);
  const flips = flippableRules(taste);
  const want = kind === "aligned" ? 0 : kind === "variation" ? 1 : 3;
  const already = new Set((pushFrom?.departs ?? []).map((d) => key(d.rule)));
  const departs: Departure[] = pushFrom ? [...pushFrom.departs] : [];
  const pool = [...flips.slice(offset % Math.max(1, flips.length)), ...flips.slice(0, offset % Math.max(1, flips.length))].filter((f) => !already.has(key(f.rule.text)));
  const target = pushFrom ? departs.length + 1 : want;
  for (const f of pool) {
    if (departs.length >= target) break;
    departs.push({ rule: f.rule.text, dimension: f.rule.dimension, instead: `${f.to[0]!.toUpperCase()}${f.to.slice(1)} instead of ${f.from} (${f.axis.label})` });
  }
  // A profile whose rules name no opposing quality still gets a real variation, stated honestly as not tied to a rule.
  const generic = GENERIC_FLIPS[(offset + departs.length) % GENERIC_FLIPS.length]!;
  const extra = departs.length < target ? generic.instead : null;
  const departedKeys = new Set(departs.map((d) => key(d.rule)));
  const follows = rules.filter((r) => !departedKeys.has(key(r.text))).map((r) => r.text);
  const kept = (dim: DimensionKey) => rules.filter((r) => r.dimension === dim && !departedKeys.has(key(r.text)));
  const flipped = (dim: DimensionKey) => departs.filter((d) => d.dimension === dim);
  const refs = taste.references ?? [];
  const group = (dim: DimensionKey, fallback: string): Recommendation[] => {
    const out: Recommendation[] = [];
    for (const d of flipped(dim)) out.push(rec(d.instead, { dimension: dim, text: d.rule }));
    for (const r of kept(dim).slice(0, 2)) out.push(rec(r.text, r));
    if (out.length === 0 && refs[0]) out.push(rec(`${fallback}, as in the reference image${refs[0].caption ? ` (${refs[0].caption.slice(0, 80)})` : ""}`, null, refs[0]));
    return out.slice(0, 3);
  };
  const environments: Recommendation[] = [];
  const env = [...kept("emotion"), ...kept("composition")][0] ?? null;
  if (env) environments.push(rec(`A setting that supports “${env.text}”`, env));
  else if (refs[1] ?? refs[0]) environments.push(rec(`A setting like the reference image${(refs[1] ?? refs[0])!.caption ? ` (${(refs[1] ?? refs[0])!.caption.slice(0, 80)})` : ""}`, null, refs[1] ?? refs[0]));

  const lookText = [...departs.map((d) => d.instead), extra ?? "", ...kept("lighting").slice(0, 1).map((r) => r.text), ...kept("composition").slice(0, 1).map((r) => r.text), ...kept("texture").slice(0, 1).map((r) => r.text)].filter(Boolean).join(". ");
  const palette = taste.palette.slice(0, kind === "experimental" ? 2 : 4);
  const colourFlip = flipped("color")[0];
  const names = NAMES[kind];
  const name = pushFrom ? `${pushFrom.name}, further`.slice(0, 80) : names[offset % names.length]!;
  const idea =
    kind === "aligned"
      ? `${subject}, told the way ${taste.name} already looks${kept("emotion")[0] ? `: ${kept("emotion")[0]!.text.toLowerCase()}` : ""}.`
      : kind === "variation"
        ? `${subject}, in the ${taste.name} look with one deliberate change: ${(departs[0]?.instead ?? extra ?? "a wider frame").toLowerCase()}.`
        : `${subject}, deliberately outside the ${taste.name} look: ${sentenceList([...departs.map((d) => d.instead.toLowerCase()), ...(extra ? [extra.toLowerCase()] : [])].slice(0, 3)) || "a different light, frame and finish"}.`;
  const base = `${lookText} ${idea}`;
  const shot = (role: "hero" | "detail" | "context", title: string, description: string): Shot => ({
    title, description, ...settingsFor(base, role),
    styling: kept("texture")[0] ? `Surfaces and props follow “${kept("texture")[0]!.text}”` : "Few props; nothing that competes with the subject",
  });
  return {
    name,
    idea: idea.slice(0, 500),
    look: (lookText || `The ${taste.name} look as it stands`).slice(0, 600),
    palette_use: (colourFlip ? colourFlip.instead : palette.length ? `${palette.map((p) => p.hex).join(", ")} from the profile's palette${kind === "experimental" ? ", with everything else left open" : ", in about the proportions the profile uses"}` : "The profile has no palette yet: keep to two or three colours").slice(0, 400),
    palette_hexes: palette.map((p) => p.hex),
    shots: [
      shot("hero", "Hero", `${subject}: the one image that carries the idea`),
      shot("detail", "Detail", `A close view of the material or the most telling part of ${subject.toLowerCase()}`),
      shot("context", "In context", `${subject} in its setting, with room for a headline`),
    ],
    risk:
      kind === "aligned"
        ? "Safe, and for that reason it may look like work you have already made."
        : kind === "variation"
          ? `The one change (${(departs[0]?.instead ?? extra ?? "the wider frame").toLowerCase()}) has to read as a decision, not a mistake.`
          : `It steps away from ${departs.length || 1} rule${departs.length === 1 ? "" : "s"}: expect it to feel unlike the brand, and a client who knows the brand may reject it.`,
    recommendations: {
      composition: [...(extra && generic.dimension === "composition" ? [rec(extra, null, refs[0])] : []), ...group("composition", "Keep the framing")].slice(0, 3),
      materials: [...(extra && generic.dimension === "texture" ? [rec(extra, null, refs[0])] : []), ...group("texture", "Keep the surfaces")].slice(0, 3),
      lighting: [...(extra && generic.dimension === "lighting" ? [rec(extra, null, refs[0])] : []), ...group("lighting", "Keep the light")].slice(0, 3),
      environments,
    },
    follows,
    departs,
  };
}

/** The three opening directions without Claude. */
export function localDirections(brief: string, taste: DirectorTaste, offset = 0): { kind: DirectionKind; content: DirectionContent }[] {
  return (["aligned", "variation", "experimental"] as const).map((kind) => ({ kind, content: localDirection(brief, taste, kind, offset) }));
}

/**
 * Recommendations must rest on something real. Keeps a line only when its rule is an exact rule of
 * the profile or its image is one of the profile's references; resolves "follows" and "departs"
 * the same way. Used on Claude's answer.
 */
export function anchorContent(c: DirectionContent, taste: DirectorTaste): DirectionContent {
  const byKey = new Map(rulesOf(taste).map((r) => [key(r.text), r]));
  const refIds = new Set((taste.references ?? []).map((r) => r.id));
  const fix = (list: Recommendation[]): Recommendation[] =>
    list.flatMap((r): Recommendation[] => {
      const rule = r.rule ? byKey.get(key(r.rule)) : undefined;
      if (rule) return [{ text: r.text, rule: rule.text, dimension: rule.dimension, asset_id: null }];
      if (r.asset_id && refIds.has(r.asset_id)) return [{ text: r.text, rule: null, dimension: null, asset_id: r.asset_id }];
      return [];
    });
  const hexes = new Set(taste.palette.map((p) => p.hex.toLowerCase()));
  return {
    ...c,
    palette_hexes: c.palette_hexes.filter((h) => hexes.has(h.toLowerCase())),
    recommendations: { composition: fix(c.recommendations.composition), materials: fix(c.recommendations.materials), lighting: fix(c.recommendations.lighting), environments: fix(c.recommendations.environments) },
    follows: c.follows.flatMap((f) => (byKey.has(key(f)) ? [byKey.get(key(f))!.text] : [])),
    departs: c.departs.flatMap((d) => {
      const r = byKey.get(key(d.rule));
      return r ? [{ rule: r.text, dimension: r.dimension, instead: d.instead }] : [];
    }),
  };
}

// ---------------------------------------------------------------------------
// Designer and client: where they pull apart (E9)
// ---------------------------------------------------------------------------

/** The points to settle before production, from `compareTastes(designer, client)`, and which directions touch them. */
export function disagreementPoints(designer: ComparableTaste, client: ComparableTaste, directions: Pick<DirectionContent, "name" | "idea" | "look" | "palette_use" | "recommendations" | "departs">[] = [], cmp: TasteComparison = compareTastes(designer, client)): DisagreementPoint[] {
  const out: DisagreementPoint[] = [];
  const designerRules = new Set(rulesOf(designer).map((r) => key(r.text)));
  const clientRules = new Set(rulesOf(client).map((r) => key(r.text)));
  const seen = new Set<string>();
  for (const dimension of DIMENSIONS) {
    for (const x of cmp.dimensions[dimension].disagreements) {
      // Two rules that both profiles hold are a tension inside each profile, not a difference between them.
      if (clientRules.has(key(x.a)) && designerRules.has(key(x.b))) continue;
      const sa = axisSides(x.a);
      const sb = axisSides(x.b);
      const pair = sa.map((s) => ({ s, o: sb.find((y) => y.axis.key === s.axis.key && y.side !== s.side) })).find((p) => p.o);
      // One point per quality: several rules on the same axis are one decision.
      const id = pair ? `${dimension}:${pair.s.axis.key}` : `${dimension}:${key(x.a)}|${key(x.b)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const touches: DisagreementPoint["touches"] = [];
      for (const d of directions) {
        // What the direction asks for: prohibitions ("never hard flash") name the side it avoids, so they are left out.
        const text = directionPieces(d).flatMap((p) => p.split(/\.\s+/)).filter((p) => !isNegativeRule(p)).join(". ");
        if (pair) {
          const side = axisSides(text).find((s) => s.axis.key === pair.s.axis.key);
          if (side) touches.push({ direction: d.name, side: side.side === pair.s.side ? "designer" : "client" });
        }
      }
      out.push({
        dimension,
        designer: x.a,
        client: x.b,
        why: x.why,
        decide: pair
          ? `Agree the ${pair.s.axis.label} before production: ${pair.s.term} (${designer.name}) or ${pair.o!.term} (${client.name}).`
          : `Decide which holds for this job before production: “${x.a}” (${designer.name}) or “${x.b}” (${client.name}).`,
        touches,
      });
    }
  }
  return out;
}

export { AXES };
