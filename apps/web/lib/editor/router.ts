/**
 * Model routing, creativity and reference roles. Pure (tests/unit/editor-router.test.ts).
 *
 *   ModelSpec                what a provider adapter declares about each model it can call
 *   routeModel(specs, need)  picks one and says why, in words a person can read; never changes the price tier
 *   creativityPlan(value)    what the "Closer to my taste … More surprising" slider changes
 *   referenceRoleText(...)   the prompt paragraph that names which reference supplies what
 *   wantsLettering / lookOf  what the prompt asks for, from plain keyword checks
 */

export type RouteOp = "generate" | "edit" | "inpaint" | "expand" | "remove_bg" | "upscale";

export interface ModelSpec {
  id: string;
  label: string;
  ops: RouteOp[];
  /** Price tier: draft images cost half the credits. */
  tier: "draft" | "final";
  maxReferences: number;
  goodAt: ("photo" | "illustration" | "lettering")[];
  /** Approximate provider cost per image, in USD. */
  costUsd: number;
  latency: "seconds" | "tens of seconds" | "minutes";
  restrictions: string[];
}

export interface RouteNeed {
  op: RouteOp;
  quality: "draft" | "final";
  references: number;
  lettering: boolean;
  look: "photo" | "illustration" | "unknown";
  /** A model id chosen by hand in Advanced; used when it is valid for this request. */
  override?: string | null;
}

export interface RouteChoice {
  model: string;
  label: string;
  reason: string;
  /** Things this choice cannot do for this request, said plainly. */
  warnings: string[];
  overridden: boolean;
  /** Models that may be picked by hand for this request. */
  options: { id: string; label: string }[];
}

export function wantsLettering(prompt: string): boolean {
  return /["“”][^"“”]{2,}["“”]/.test(prompt) || /\b(headline|lettering|typograph\w*|slogan|caption|wordmark|title text|text (?:that )?(?:says|saying|reading)|with the words?|poster with)\b/i.test(prompt);
}

export function lookOf(prompt: string): RouteNeed["look"] {
  if (/\b(illustrat\w*|drawing|drawn|sketch|line art|vector|watercolou?r|painting|painted|cartoon|engraving|collage|3d render)\b/i.test(prompt)) return "illustration";
  if (/\b(photo\w*|shot|lens|35mm|50mm|85mm|studio|macro|depth of field|bokeh)\b/i.test(prompt)) return "photo";
  return "unknown";
}

export function routeModel(specs: ModelSpec[], need: RouteNeed): RouteChoice {
  const forOp = specs.filter((s) => s.ops.includes(need.op));
  // Only generating has a draft tier; every other operation uses its one kind of model.
  const tiered = need.op === "generate" ? forOp.filter((s) => s.tier === need.quality) : forOp;
  const pool = tiered.length ? tiered : forOp;
  if (pool.length === 0) throw new Error(`No model is declared for ${need.op}`);
  const options = pool.map((s) => ({ id: s.id, label: s.label }));
  const warningsFor = (s: ModelSpec) => [
    need.references > 0 && s.maxReferences === 0 ? `${s.label} cannot use reference images: they are left out. Switch to Final to use them.` : "",
    need.references > s.maxReferences && s.maxReferences > 0 ? `${s.label} takes at most ${s.maxReferences} references: the first ${s.maxReferences} are used.` : "",
    need.lettering && !s.goodAt.includes("lettering") ? `${s.label} is unreliable with lettering. Add words as a text layer instead: they are set in real type.` : "",
  ].filter(Boolean);
  const manual = need.override ? pool.find((s) => s.id === need.override) : undefined;
  if (manual) return { model: manual.id, label: manual.label, reason: "Chosen by hand in Advanced.", warnings: warningsFor(manual), overridden: true, options };

  const score = (s: ModelSpec) =>
    (need.references > 0 ? (s.maxReferences > 0 ? 4 : -4) : s.maxReferences === 0 ? 1 : 0) +
    (need.lettering && s.goodAt.includes("lettering") ? 3 : 0) +
    (need.look !== "unknown" && s.goodAt.includes(need.look) ? 2 : 0);
  const best = [...pool].sort((a, b) => score(b) - score(a) || a.costUsd - b.costUsd)[0]!;
  const why: string[] = [];
  if (need.op !== "generate") why.push(`the model for ${need.op.replace("_", " ")}`);
  else {
    why.push(need.quality === "draft" ? "draft quality: fastest, half the credits" : "final quality");
    if (need.references > 0 && best.maxReferences > 0) why.push(`it can follow your ${need.references} reference image${need.references === 1 ? "" : "s"}`);
    if (need.references === 0 && best.maxReferences === 0 && need.quality === "final") why.push("no references, so the text-to-image model is used");
    if (need.lettering && best.goodAt.includes("lettering")) why.push("the prompt asks for lettering, which it handles best");
    if (need.look !== "unknown" && best.goodAt.includes(need.look)) why.push(`suited to ${need.look === "photo" ? "photographs" : "illustration"}`);
  }
  const reason = `${best.label}: ${why.join("; ")}.`;
  return { model: best.id, label: best.label, reason, warnings: warningsFor(best), overridden: false, options };
}

// ---------------------------------------------------------------------------

export interface CreativityPlan {
  level: "closer" | "balanced" | "surprising";
  label: string;
  /** Added to the prompt after the brand rules; null in the middle. */
  line: string | null;
  /** How many of the taste's own reference images are attached. */
  tasteReferences: number;
  /** Whether the review may regenerate drafts that stray from the rules. */
  refine: boolean;
}

export const CREATIVITY_DEFAULT = 50;

export function creativityPlan(value: number | null | undefined): CreativityPlan {
  const v = Math.max(0, Math.min(100, Math.round(value ?? CREATIVITY_DEFAULT)));
  if (v <= 33) {
    return {
      level: "closer", label: "Closer to my taste", tasteReferences: 10, refine: true,
      line: "Follow the brand rules above strictly. Where there is a choice, take the most characteristic solution for this brand: its usual light, its usual framing, its palette only.",
    };
  }
  if (v >= 67) {
    return {
      level: "surprising", label: "More surprising", tasteReferences: v >= 85 ? 1 : 3, refine: false,
      line: `Treat the brand rules above as a starting point, not a checklist. Keep the palette recognisable, but make ${v >= 85 ? "two unexpected choices" : "one unexpected choice"} in composition, light or the treatment of the subject that this brand has not tried before.`,
    };
  }
  return { level: "balanced", label: "Balanced", line: null, tasteReferences: 10, refine: true };
}

// ---------------------------------------------------------------------------

export const REFERENCE_ROLES = {
  style: { label: "Style", takes: "the overall style and finish" },
  light: { label: "Light", takes: "the lighting: direction, hardness and colour of the light" },
  composition: { label: "Composition", takes: "the composition: framing, camera angle and where things sit" },
  colour: { label: "Colour", takes: "the colour palette" },
  subject: { label: "Subject", takes: "the subject: show this same object or person" },
} as const;
export type ReferenceRole = keyof typeof REFERENCE_ROLES;
export const REFERENCE_ROLE_IDS = Object.keys(REFERENCE_ROLES) as [ReferenceRole, ...ReferenceRole[]];

export interface RoledReference {
  asset_id: string;
  role: ReferenceRole;
  /** 0 to 100. */
  strength: number;
}

export function strengthWords(strength: number): string {
  return strength < 34 ? "as a light hint" : strength < 67 ? "clearly" : "closely";
}

/**
 * The paragraph that tells the model which attached image supplies what. `order` is the list of
 * reference ids in the order they are attached; `offset` is 1 when the source image comes first.
 * References that are attached without a role are not mentioned. Returns "" when nothing has a role.
 */
export function referenceRoleText(roles: RoledReference[], order: string[], offset = 0): string {
  const lines = roles.flatMap((r) => {
    const i = order.indexOf(r.asset_id);
    if (i < 0) return [];
    return [`attached image ${i + 1 + offset} supplies ${REFERENCE_ROLES[r.role].takes} (follow it ${strengthWords(r.strength)}) and nothing else`];
  });
  if (lines.length === 0) return "";
  return `Reference roles: ${lines.join("; ")}. Do not copy anything from a reference beyond its role.`;
}
