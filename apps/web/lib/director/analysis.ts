/**
 * The director's measurements: everything here is counted or computed from data the workspace
 * already has, with the sample size next to every statement and a stated minimum below which it
 * says "not enough". Pure and deterministic; unit tested in tests/unit/director-analysis.test.ts.
 *
 *   setOutliers        E4  which images break a set (palette, light, crop, finish, overall look)
 *   exportCheck        E5  at most three suggestions before an export; never blocks
 *   repetitivePatterns E15 "8 of your last 10 are centred and dark"
 *   rejectionGroups    E7  past rejections grouped into reasons, with a rule to add
 *   rejectionRisk      E6  will the client reject this image, with the counts behind the flag
 *   risingTerms        E16 what is moving in the workspace's own recent saves
 */
import { SAFE_AREAS, safeRect, smartCropRect, type Box } from "@atelier/shared";
import { cosineSim } from "../taste/aggregate";
import { imageTerms, paletteStats, type TasteImage } from "../taste/features";
import type { FitExplanation } from "../taste/explain";
import type { DimensionKey } from "../taste/model";
import { axisSides, sentenceList, tokenSet, tokens } from "../taste/text";

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const mad = (xs: number[], med: number) => median(xs.map((x) => Math.abs(x - med)));

// ---------------------------------------------------------------------------
// E4 Review as a set
// ---------------------------------------------------------------------------

export const MIN_SET_IMAGES = 4;
export const SET_DIMENSIONS = ["palette", "light", "crop", "finish", "look"] as const;
export type SetDimension = (typeof SET_DIMENSIONS)[number];
export const SET_DIMENSION_LABEL: Record<SetDimension, string> = { palette: "Palette", light: "Light", crop: "Crop", finish: "Finish", look: "Overall look" };

export interface SetImage extends Pick<TasteImage, "id" | "palette" | "embedding" | "analysis" | "tags"> {
  /** Share of the frame the subject box covers (0 to 1), when the analysis found one. */
  subject_area?: number | null;
}

export interface SetFinding {
  asset_id: string;
  dimension: SetDimension;
  /** What is different about this image. */
  text: string;
  /** What to change. */
  change: string;
}

export interface SetReview {
  enough: boolean;
  images: number;
  findings: SetFinding[];
  /** Dimensions that could be measured for this set; the others are not judged, not passed. */
  measured: SetDimension[];
  summary: string;
}

/** Far from the middle of the set: a robust z-score above 2.5 and a difference large enough to see. */
function farOut(values: (number | null)[], floor: number): { index: number; value: number; med: number }[] {
  const known = values.filter((v): v is number => v !== null);
  if (known.length < MIN_SET_IMAGES) return [];
  const med = median(known);
  const spread = 1.4826 * mad(known, med) + 0.02;
  const out: { index: number; value: number; med: number }[] = [];
  values.forEach((v, index) => {
    if (v !== null && Math.abs(v - med) > floor && Math.abs(v - med) / spread > 2.5) out.push({ index, value: v, med });
  });
  return out;
}

export function setOutliers(images: SetImage[]): SetReview {
  if (images.length < MIN_SET_IMAGES) {
    return { enough: false, images: images.length, findings: [], measured: [], summary: `A set needs at least ${MIN_SET_IMAGES} images before one of them can be called the odd one out. This one has ${images.length}.` };
  }
  const findings: SetFinding[] = [];
  const measured: SetDimension[] = [];
  const stats = images.map((i) => paletteStats(i.palette));
  if (stats.filter(Boolean).length >= MIN_SET_IMAGES) {
    measured.push("palette", "light");
    for (const o of farOut(stats.map((s) => s?.warmth ?? null), 0.3)) {
      const warmer = o.value > o.med;
      findings.push({ asset_id: images[o.index]!.id, dimension: "palette", text: `Noticeably ${warmer ? "warmer" : "cooler"} than the rest of the set.`, change: `${warmer ? "Cool" : "Warm"} the colour balance to match the others.` });
    }
    for (const o of farOut(stats.map((s) => s?.saturation ?? null), 0.22)) {
      const more = o.value > o.med;
      findings.push({ asset_id: images[o.index]!.id, dimension: "palette", text: `${more ? "More saturated" : "More muted"} than the rest of the set.`, change: `${more ? "Pull the saturation down" : "Bring some colour back"} to sit with the others.` });
    }
    for (const o of farOut(stats.map((s) => s?.brightness ?? null), 0.18)) {
      const lighter = o.value > o.med;
      findings.push({ asset_id: images[o.index]!.id, dimension: "light", text: `${lighter ? "Brighter" : "Darker"} than the rest of the set.`, change: `${lighter ? "Bring the exposure down" : "Lift the exposure"} so it matches the others.` });
    }
    for (const o of farOut(stats.map((s) => s?.contrast ?? null), 0.25)) {
      const more = o.value > o.med;
      findings.push({ asset_id: images[o.index]!.id, dimension: "light", text: `${more ? "Harder" : "Flatter"} contrast than the rest of the set.`, change: `${more ? "Soften the light" : "Add contrast"} to match the others.` });
    }
  }
  const areas = images.map((i) => (typeof i.subject_area === "number" && i.subject_area > 0 ? i.subject_area : null));
  const knownAreas = areas.filter((a): a is number => a !== null);
  if (knownAreas.length >= MIN_SET_IMAGES) {
    measured.push("crop");
    const med = median(knownAreas);
    areas.forEach((a, i) => {
      if (a === null) return;
      if (a > med * 1.8) findings.push({ asset_id: images[i]!.id, dimension: "crop", text: `The subject fills ${Math.round(a * 100)}% of the frame; the set's usual is ${Math.round(med * 100)}%.`, change: "Pull back, or extend the background, so the subject sits at the same scale as the others." });
      else if (a < med * 0.55) findings.push({ asset_id: images[i]!.id, dimension: "crop", text: `The subject fills ${Math.round(a * 100)}% of the frame; the set's usual is ${Math.round(med * 100)}%.`, change: "Crop in so the subject sits at the same scale as the others." });
    });
  }
  const finish = images.map((i) => axisSides(imageTerms(i)).find((s) => s.axis.key === "finish")?.side ?? null);
  const withFinish = finish.filter(Boolean);
  if (withFinish.length >= MIN_SET_IMAGES) {
    measured.push("finish");
    const a = withFinish.filter((f) => f === "a").length;
    const major = a >= withFinish.length * 0.6 ? "a" : withFinish.length - a >= withFinish.length * 0.6 ? "b" : null;
    if (major) finish.forEach((f, i) => {
      if (f && f !== major) findings.push({ asset_id: images[i]!.id, dimension: "finish", text: `${major === "a" ? "Glossy" : "Matte"} surfaces where the rest of the set is ${major === "a" ? "matte" : "glossy"}.`, change: `Make the finish ${major === "a" ? "matte" : "glossy"} like the others.` });
    });
  }
  const withVec = images.filter((i) => i.embedding && i.embedding.length);
  if (withVec.length >= MIN_SET_IMAGES && withVec.length === images.length) {
    measured.push("look");
    const sims = images.map((img, i) => {
      const others = images.filter((_, j) => j !== i).map((o) => o.embedding!);
      const centroid = others[0]!.map((_, k) => others.reduce((n, v) => n + (v[k] ?? 0), 0) / others.length);
      return cosineSim(img.embedding!, centroid);
    });
    const med = median(sims);
    const spread = 1.4826 * mad(sims, med) + 0.01;
    sims.forEach((s, i) => {
      if (med - s > 0.08 && (med - s) / spread > 2.5 && !findings.some((f) => f.asset_id === images[i]!.id)) {
        findings.push({ asset_id: images[i]!.id, dimension: "look", text: "Looks unlike the others overall (its image fingerprint is the furthest from the set).", change: "Compare it side by side with two of the others: subject, setting or styling is likely different." });
      }
    });
  }
  const flagged = new Set(findings.map((f) => f.asset_id)).size;
  const summary = measured.length === 0
    ? "These images have not been analysed yet, so the set cannot be compared."
    : flagged === 0
      ? `All ${images.length} images sit together on ${sentenceList(measured.map((m) => SET_DIMENSION_LABEL[m].toLowerCase()))}.`
      : `${flagged} of ${images.length} image${images.length === 1 ? "" : "s"} break${flagged === 1 ? "s" : ""} the set.`;
  return { enough: true, images: images.length, findings, measured, summary };
}

// ---------------------------------------------------------------------------
// E5 Before you export
// ---------------------------------------------------------------------------

export interface ExportCheckInput {
  assets: { id: string; width: number | null; height: number | null; subject: Box | null; brand_match: number | null }[];
  presets: { id: string; label: string; width: number; height: number }[];
  fit: "smart" | "crop" | "expand";
  overlay: { logo?: boolean; logo_position?: string; text?: string; text_position?: string } | null;
}

export interface ExportSuggestion {
  kind: "crop" | "safe_area" | "legibility" | "off_brand" | "protection";
  title: string;
  detail: string;
  /** A setting change that resolves it, when one exists. */
  fix: { fit?: "smart"; text_position?: "top" | "center" | "bottom"; label: string } | null;
  /** Higher first. */
  weight: number;
}

export interface ExportCheck {
  suggestions: ExportSuggestion[];
  checked: { files: number; images: number; with_subject: number; with_brand_score: number };
  note: string;
}

export const OFF_BRAND_BELOW = 0.45;
export const MAX_SUGGESTIONS = 3;
/** The export pipeline's headline size and bar, mirrored here (lib/export-pipeline.ts applyOverlay). */
export function overlayMetrics(w: number, h: number, position: string) {
  const size = Math.max(10, Math.round(Math.min(w, h) * (h < 150 ? 0.28 : 0.06)));
  const barH = Math.round(size * 2.2);
  const y = position === "top" ? 0 : position === "center" ? Math.round((h - barH) / 2) : h - barH;
  return { size, barH, y };
}
/** Average advance of a bold sans capital-and-lowercase mix, as a share of the font size. */
const CHAR_WIDTH = 0.58;

/** Where the subject lands in the exported frame, in pixels; null when it cannot be known. */
function subjectInFrame(sw: number, sh: number, tw: number, th: number, subject: Box, mode: "crop" | "expand"): Box {
  if (mode === "crop") {
    const r = smartCropRect(sw, sh, tw, th, subject);
    const k = tw / r.width;
    return { x: (subject.x * sw - r.x) * k, y: (subject.y * sh - r.y) * k, width: subject.width * sw * k, height: subject.height * sh * k };
  }
  const k = Math.min(tw / sw, th / sh);
  const ox = (tw - sw * k) / 2;
  const oy = (th - sh * k) / 2;
  return { x: ox + subject.x * sw * k, y: oy + subject.y * sh * k, width: subject.width * sw * k, height: subject.height * sh * k };
}

export function exportCheck(input: ExportCheckInput): ExportCheck {
  const out: ExportSuggestion[] = [];
  const names = (ids: Set<string>) => {
    const labels = input.presets.filter((p) => ids.has(p.id)).map((p) => p.label);
    return labels.length > 4 ? `${labels.slice(0, 3).join(", ")} and ${labels.length - 3} more` : sentenceList(labels);
  };
  const cut = new Set<string>();
  const unsafe = new Set<string>();
  const covered = new Set<string>();
  let cutFiles = 0;
  let withSubject = 0;
  for (const a of input.assets) {
    if (!a.width || !a.height || !a.subject) continue;
    withSubject++;
    for (const p of input.presets) {
      if (a.width * p.height === a.height * p.width) continue;
      const rect = smartCropRect(a.width, a.height, p.width, p.height, a.subject);
      const cropFraction = a.width / a.height > p.width / p.height ? 1 - (p.width / p.height) / (a.width / a.height) : 1 - (a.width / a.height) / (p.width / p.height);
      const willExpand = input.fit === "expand" || (input.fit === "smart" && (cropFraction > 0.35 || !rect.subjectFullyVisible));
      if (input.fit === "crop" && !rect.subjectFullyVisible) {
        cut.add(p.id);
        cutFiles++;
        continue;
      }
      const s = subjectInFrame(a.width, a.height, p.width, p.height, a.subject, willExpand ? "expand" : "crop");
      const safe = safeRect(p.id, p.width, p.height);
      const tol = Math.min(p.width, p.height) * 0.02;
      // Only formats where a platform covers or crops an edge; a plain 5% margin is not worth a warning.
      if (SAFE_AREAS[p.id as keyof typeof SAFE_AREAS] && (s.x < safe.x - tol || s.y < safe.y - tol || s.x + s.width > safe.x + safe.width + tol || s.y + s.height > safe.y + safe.height + tol)) unsafe.add(p.id);
      if (input.overlay?.text) {
        const m = overlayMetrics(p.width, p.height, input.overlay.text_position ?? "bottom");
        const overlap = Math.min(s.y + s.height, m.y + m.barH) - Math.max(s.y, m.y);
        if (overlap > s.height * 0.2) covered.add(p.id);
      }
    }
  }
  if (cut.size) out.push({ kind: "crop", weight: 100, title: `“Always crop” cuts into the subject in ${cutFiles} file${cutFiles === 1 ? "" : "s"}`, detail: `Affected sizes: ${names(cut)}. Smart fit extends the background instead of cutting the subject.`, fix: { fit: "smart", label: "Use Smart fit" } });

  const text = input.overlay?.text?.trim() ?? "";
  if (text) {
    const tooLong = new Set<string>();
    const tiny = new Set<string>();
    let maxChars = Infinity;
    for (const p of input.presets) {
      const m = overlayMetrics(p.width, p.height, input.overlay?.text_position ?? "bottom");
      const fits = Math.floor((p.width * 0.94) / (m.size * CHAR_WIDTH));
      maxChars = Math.min(maxChars, fits);
      if (text.length > fits) tooLong.add(p.id);
      else if (m.size < 14) tiny.add(p.id);
    }
    if (tooLong.size) out.push({ kind: "legibility", weight: 90, title: `The headline is too long for ${tooLong.size} size${tooLong.size === 1 ? "" : "s"}`, detail: `At ${names(tooLong)} it runs past the edges. About ${maxChars} characters fit every size you chose; this one has ${text.length}.`, fix: null });
    else if (tiny.size) out.push({ kind: "legibility", weight: 40, title: `The headline will be very small at ${tiny.size} size${tiny.size === 1 ? "" : "s"}`, detail: `Under 14 pixels high at ${names(tiny)}. Consider leaving the headline off those.`, fix: null });
    if (covered.size) {
      const pos = input.overlay?.text_position ?? "bottom";
      const alt = pos === "bottom" ? "top" : "bottom";
      out.push({ kind: "legibility", weight: 70, title: `The headline bar covers the subject at ${covered.size} size${covered.size === 1 ? "" : "s"}`, detail: `At ${names(covered)} the bar sits over the subject.`, fix: { text_position: alt, label: `Move the headline to the ${alt}` } });
    }
    const hidden = new Set<string>();
    for (const p of input.presets) {
      const m = overlayMetrics(p.width, p.height, input.overlay?.text_position ?? "bottom");
      const safe = safeRect(p.id, p.width, p.height);
      // Only platform overlays (more than the default 5% margin) hide a headline.
      if ((m.y + m.barH > safe.y + safe.height && safe.y + safe.height < p.height * 0.93) || (m.y < safe.y && safe.y > p.height * 0.07)) hidden.add(p.id);
    }
    if (hidden.size) out.push({ kind: "safe_area", weight: 80, title: `The headline sits under the platform's interface at ${hidden.size} size${hidden.size === 1 ? "" : "s"}`, detail: `At ${names(hidden)} the app covers that edge with its own buttons or labels.`, fix: { text_position: "center", label: "Move the headline to the centre" } });
  }
  if (unsafe.size) out.push({ kind: "safe_area", weight: 60, title: `The subject reaches outside the safe area at ${unsafe.size} size${unsafe.size === 1 ? "" : "s"}`, detail: `At ${names(unsafe)} part of the subject sits where the platform crops or covers the image. Check those files before posting.`, fix: null });

  const scored = input.assets.filter((a) => typeof a.brand_match === "number");
  const off = scored.filter((a) => a.brand_match! < OFF_BRAND_BELOW);
  if (off.length) out.push({ kind: "off_brand", weight: 50, title: `${off.length} of ${scored.length} image${scored.length === 1 ? "" : "s"} score${off.length === 1 ? "s" : ""} low against the brand profile`, detail: `Below ${Math.round(OFF_BRAND_BELOW * 100)}% brand match (lowest ${Math.round(Math.min(...off.map((a) => a.brand_match!)) * 100)}%). Worth a second look before these go out.`, fix: null });

  out.sort((a, b) => b.weight - a.weight);
  const files = input.assets.length * input.presets.length;
  const unknown = input.assets.length - withSubject;
  return {
    suggestions: out.slice(0, MAX_SUGGESTIONS),
    checked: { files, images: input.assets.length, with_subject: withSubject, with_brand_score: scored.length },
    note: unknown > 0 ? `Crop and safe-area checks ran on ${withSubject} of ${input.assets.length} image${input.assets.length === 1 ? "" : "s"}: the other${unknown === 1 ? " has" : "s have"} no detected subject.` : "",
  };
}

// ---------------------------------------------------------------------------
// E15 Repetitive patterns
// ---------------------------------------------------------------------------

export const MIN_PATTERN_IMAGES = 8;
export const PATTERN_SHARE = 0.7;

export type PatternImage = Pick<TasteImage, "id" | "palette" | "analysis" | "tags">;
export interface Pattern {
  attribute: string;
  value: string;
  count: number;
  of: number;
  asset_ids: string[];
  /** One way to vary. */
  vary: string;
}
export interface PatternReport {
  enough: boolean;
  n: number;
  patterns: Pattern[];
  headline: string;
  suggestion: string | null;
}

const VARY: Record<string, Record<string, string>> = {
  placement: { centred: "Place the subject off-centre in the next one", "off-centre": "Try one centred, symmetrical frame" },
  key: { dark: "Try one bright, high-key frame", bright: "Try one dark, low-key frame" },
  temperature: { warm: "Try one cool, neutral-white frame", cool: "Try one warm frame" },
  light: { soft: "Try one hard, direct light", hard: "Try one soft, diffused light" },
  distance: { close: "Pull back for one wide frame", wide: "Go in close for one detail" },
  saturation: { muted: "Try one with a saturated accent", vivid: "Try one muted, tonal frame" },
};

function attributesOf(i: PatternImage): Record<string, string> {
  const out: Record<string, string> = {};
  const sides = new Map(axisSides(`${i.analysis?.composition ?? ""} ${i.analysis?.lighting ?? ""} ${(i.analysis?.style_keywords ?? []).join(" ")}`).map((s) => [s.axis.key, s.side]));
  // "at centre", "in the middle" and "central" say the same as the axis word "centred".
  const comp = (i.analysis?.composition ?? "").toLowerCase();
  if (sides.has("balance")) out.placement = sides.get("balance") === "a" ? "centred" : "off-centre";
  else if (/\b(off[\s-]?cent(re|er)|rule of thirds|to one side)\b/.test(comp)) out.placement = "off-centre";
  else if (/\b(cent(re|er)|middle)\b/.test(comp)) out.placement = "centred";
  if (sides.has("light")) out.light = sides.get("light") === "a" ? "soft" : "hard";
  if (sides.has("distance")) out.distance = sides.get("distance") === "a" ? "close" : "wide";
  const s = paletteStats(i.palette);
  if (s) {
    if (s.brightness < 0.35) out.key = "dark";
    else if (s.brightness > 0.65) out.key = "bright";
    if (s.warmth > 0.25) out.temperature = "warm";
    else if (s.warmth < -0.25) out.temperature = "cool";
    if (s.saturation < 0.2) out.saturation = "muted";
    else if (s.saturation > 0.55) out.saturation = "vivid";
  }
  const subject = i.analysis?.subjects?.[0]?.trim().toLowerCase();
  if (subject && subject !== "scene") out.subject = subject;
  return out;
}

/** Over the last images (newest first), which qualities repeat in at least PATTERN_SHARE of them. */
export function repetitivePatterns(images: PatternImage[]): PatternReport {
  const n = images.length;
  if (n < MIN_PATTERN_IMAGES) return { enough: false, n, patterns: [], headline: `Not enough yet: ${n} of the ${MIN_PATTERN_IMAGES} recent outputs and approvals needed.`, suggestion: null };
  const counts = new Map<string, { attribute: string; value: string; ids: string[] }>();
  for (const img of images) {
    for (const [attribute, value] of Object.entries(attributesOf(img))) {
      const k = `${attribute}:${value}`;
      (counts.get(k) ?? counts.set(k, { attribute, value, ids: [] }).get(k)!).ids.push(img.id);
    }
  }
  const patterns: Pattern[] = [...counts.values()]
    .filter((c) => c.ids.length / n >= PATTERN_SHARE)
    .sort((a, b) => b.ids.length - a.ids.length)
    .map((c) => ({ attribute: c.attribute, value: c.value, count: c.ids.length, of: n, asset_ids: c.ids, vary: VARY[c.attribute]?.[c.value] ?? `Try one that is not ${c.value}` }));
  if (patterns.length === 0) return { enough: true, n, patterns, headline: `No strong repetition in your last ${n}: nothing is shared by ${Math.round(PATTERN_SHARE * 100)}% or more of them.`, suggestion: null };
  // The headline counts the images that have every one of the top two qualities, so the number is exact.
  const top = patterns.slice(0, 2);
  const both = images.filter((i) => top.every((p) => p.asset_ids.includes(i.id))).length;
  const phrase = (p: Pattern) => (p.attribute === "subject" ? `of ${p.value}` : p.attribute === "light" ? `in ${p.value} light` : p.value);
  const headline = top.length === 2 && both / n >= PATTERN_SHARE
    ? `${both} of your last ${n} are ${phrase(top[0]!)} and ${phrase(top[1]!)}.`
    : `${top[0]!.count} of your last ${n} are ${phrase(top[0]!)}.`;
  return { enough: true, n, patterns, headline, suggestion: patterns.find((p) => p.attribute !== "subject")?.vary ?? patterns[0]!.vary };
}

// ---------------------------------------------------------------------------
// E7 Why designs were rejected
// ---------------------------------------------------------------------------

export interface RejectionEntry {
  id: string;
  asset_id: string;
  reason: string | null;
  decision: "rejected" | "changes_requested";
  actor_kind: "team" | "client";
}

export interface RejectionGroup {
  key: string;
  label: string;
  count: number;
  /** Up to three of the reasons as written. */
  examples: { entry_id: string; asset_id: string; reason: string }[];
  asset_ids: string[];
  /** A rule that would have prevented these, when the reasons point at one. */
  suggested_rule: { dimension: DimensionKey; text: string } | null;
}

export interface RejectionReport {
  total: number;
  with_reason: number;
  groups: RejectionGroup[];
  enough: boolean;
}

export const MIN_REJECTIONS = 3;

const REASON_GROUPS: { key: string; label: string; words: string[]; dimension: DimensionKey; rules: { words: string[]; text: string }[] }[] = [
  { key: "colour", label: "Colour", words: ["colour", "palette", "saturated", "saturation", "tone", "hue", "orange", "blue", "green", "red", "yellow", "pink", "warm", "cool", "cold", "garish"], dimension: "color",
    rules: [{ words: ["saturated", "saturation", "garish", "vivid", "loud"], text: "Never use saturated, loud colour" }, { words: ["cold", "cool", "blue"], text: "Avoid cool, blue colour casts" }, { words: ["warm", "orange", "yellow"], text: "Avoid a heavy warm cast" }, { words: ["palette", "colour"], text: "Keep to the palette colours only" }] },
  { key: "light", label: "Light", words: ["dark", "light", "lighting", "bright", "shadow", "flash", "exposure", "contrast", "harsh", "flat", "dim", "underexposed", "overexposed"], dimension: "lighting",
    rules: [{ words: ["dark", "dim", "underexposed", "shadow"], text: "Never leave the subject dark or underlit" }, { words: ["harsh", "flash", "hard"], text: "Never use harsh, direct flash" }, { words: ["bright", "overexposed"], text: "Avoid blown-out, overexposed frames" }, { words: ["flat"], text: "Avoid flat, shadowless light" }] },
  { key: "composition", label: "Crop and composition", words: ["crop", "cropped", "cut", "framing", "composition", "busy", "cluttered", "clutter", "empty", "centred", "angle", "tight", "space", "background", "messy"], dimension: "composition",
    rules: [{ words: ["busy", "cluttered", "clutter", "messy"], text: "Never clutter the frame: keep the background clear" }, { words: ["crop", "cropped", "cut", "tight"], text: "Never crop into the subject" }, { words: ["empty", "space"], text: "Avoid large empty areas around the subject" }] },
  { key: "product", label: "Product and logo", words: ["product", "logo", "label", "packaging", "shape", "wrong", "inaccurate", "distorted", "bottle", "pack"], dimension: "composition",
    rules: [{ words: ["product", "label", "packaging", "distorted", "shape", "inaccurate"], text: "Never alter the product's shape, label or packaging" }, { words: ["logo"], text: "Never redraw or distort the logo" }] },
  { key: "text", label: "Text and type", words: ["text", "type", "font", "typo", "headline", "copy", "lettering", "words", "spelling"], dimension: "typography",
    rules: [{ words: ["text", "lettering", "words", "spelling", "typo"], text: "Never render lettering inside the image" }, { words: ["font", "type", "headline"], text: "Use the brand typeface for every headline" }] },
  { key: "mood", label: "Mood and tone", words: ["mood", "feel", "feeling", "tone", "vibe", "boring", "generic", "cheap", "serious", "playful", "premium", "brand", "offbrand"], dimension: "emotion",
    rules: [{ words: ["generic", "boring", "stock"], text: "Avoid generic, stock-looking scenes" }, { words: ["cheap", "premium"], text: "Never look cheap: keep materials and finish premium" }] },
  { key: "quality", label: "Image quality", words: ["blurry", "blur", "artefact", "artifact", "pixelated", "quality", "fake", "plastic", "hands", "fingers", "weird", "glitch", "resolution"], dimension: "texture",
    rules: [{ words: ["fake", "plastic", "artificial"], text: "Avoid plastic, artificial-looking surfaces" }] },
];

/** Group rejections by the words in their reasons. A reason can sit in one group only (the first that matches most words). */
export function rejectionGroups(entries: RejectionEntry[]): RejectionReport {
  const withReason = entries.filter((e) => (e.reason ?? "").trim().length >= 3);
  const buckets = new Map<string, RejectionEntry[]>();
  for (const e of withReason) {
    const words = tokenSet(e.reason);
    let best: { key: string; hits: number } | null = null;
    for (const g of REASON_GROUPS) {
      const hits = g.words.filter((w) => words.has(tokens(w)[0] ?? w)).length;
      if (hits > 0 && (!best || hits > best.hits)) best = { key: g.key, hits };
    }
    const k = best?.key ?? "other";
    (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(e);
  }
  const groups: RejectionGroup[] = [];
  for (const [k, list] of buckets) {
    const def = REASON_GROUPS.find((g) => g.key === k);
    let suggested: RejectionGroup["suggested_rule"] = null;
    if (def) {
      // A rule is suggested only when at least two reasons point at it.
      for (const r of def.rules) {
        const n = list.filter((e) => r.words.some((w) => tokenSet(e.reason).has(tokens(w)[0] ?? w))).length;
        if (n >= 2) {
          suggested = { dimension: def.dimension, text: r.text };
          break;
        }
      }
    }
    groups.push({
      key: k, label: def?.label ?? "Other reasons", count: list.length,
      examples: list.slice(0, 3).map((e) => ({ entry_id: e.id, asset_id: e.asset_id, reason: e.reason!.trim().slice(0, 240) })),
      asset_ids: [...new Set(list.map((e) => e.asset_id))], suggested_rule: suggested,
    });
  }
  groups.sort((a, b) => b.count - a.count);
  return { total: entries.length, with_reason: withReason.length, groups, enough: withReason.length >= MIN_REJECTIONS };
}

// ---------------------------------------------------------------------------
// E6 What a client may reject
// ---------------------------------------------------------------------------

/** A risk flag needs this many recorded decisions, of which this many rejections, or a client profile with rules. */
export const RISK_MIN = { decisions: 8, rejections: 3, client_rules: 3, neighbours: 5 } as const;

export interface PastDecision {
  asset_id: string;
  decision: "approved" | "rejected";
  reason: string | null;
  embedding: number[] | null;
}

export interface RiskFlag {
  asset_id: string;
  risk: "low" | "medium" | "high" | null;
  reason: string;
  evidence: {
    decisions: number;
    rejections: number;
    approvals: number;
    /** How many of the most similar past decisions were looked at, and how many of those were rejections. */
    neighbours: number;
    neighbours_rejected: number;
    client_rules: number;
    /** 0 to 100 from explainFit against the client profile; null without one. */
    client_fit: number | null;
    common_reason: string | null;
  };
}

export function rejectionRisk(image: Pick<TasteImage, "id" | "embedding">, past: PastDecision[], client: { name: string; fit: FitExplanation } | null): RiskFlag {
  const usable = past.filter((p) => p.asset_id !== image.id);
  const rejections = usable.filter((p) => p.decision === "rejected").length;
  const approvals = usable.length - rejections;
  const clientRules = client?.fit.basis.rules ?? 0;
  const clientFit = client && client.fit.score !== null && clientRules >= RISK_MIN.client_rules ? Math.round(client.fit.score * 100) : null;
  const historyOk = usable.length >= RISK_MIN.decisions && rejections >= RISK_MIN.rejections && Boolean(image.embedding);
  const evidence: RiskFlag["evidence"] = { decisions: usable.length, rejections, approvals, neighbours: 0, neighbours_rejected: 0, client_rules: clientRules, client_fit: clientFit, common_reason: null };
  if (!historyOk && clientFit === null) {
    return {
      asset_id: image.id, risk: null, evidence,
      reason: `Not enough history: ${usable.length} past decision${usable.length === 1 ? "" : "s"} with ${rejections} rejection${rejections === 1 ? "" : "s"} (needs ${RISK_MIN.decisions} with ${RISK_MIN.rejections})${client ? `, and ${client.name} has ${clientRules} rule${clientRules === 1 ? "" : "s"} (needs ${RISK_MIN.client_rules})` : ", and no client profile is chosen"}.`,
    };
  }
  const parts: string[] = [];
  let level = 0;
  if (historyOk) {
    const near = usable.filter((p) => p.embedding && p.embedding.length === image.embedding!.length)
      .map((p) => ({ p, sim: cosineSim(image.embedding!, p.embedding!) })).sort((a, b) => b.sim - a.sim).slice(0, RISK_MIN.neighbours);
    const nearRejected = near.filter((x) => x.p.decision === "rejected");
    evidence.neighbours = near.length;
    evidence.neighbours_rejected = nearRejected.length;
    if (near.length >= 3) {
      const share = nearRejected.length / near.length;
      const baseline = rejections / usable.length;
      if (share >= 0.6) level = Math.max(level, 2);
      else if (share >= 0.4 && share > baseline) level = Math.max(level, 1);
      const reasons = nearRejected.map((x) => x.p.reason?.trim()).filter((r): r is string => Boolean(r && r.length >= 3));
      evidence.common_reason = reasons[0]?.slice(0, 160) ?? null;
      parts.push(`${nearRejected.length} of the ${near.length} most similar past images were rejected (${rejections} rejections in ${usable.length} decisions overall)${evidence.common_reason ? `; one reason given: “${evidence.common_reason}”` : ""}.`);
    }
  }
  if (client && clientFit !== null) {
    const never = client.fit.caution?.kind === "never" ? client.fit.caution : null;
    if (never) {
      // The match is by the words describing the image, so on its own it is a "may", not a "likely".
      level = Math.max(level, clientFit < 35 ? 2 : 1);
      parts.push(`It may touch something ${client.name} rules out (${clientFit}% fit over ${clientRules} rules): ${never.text}`);
    } else if (clientFit < 35) {
      level = Math.max(level, 2);
      parts.push(`It fits ${client.name} at ${clientFit}% (${clientRules} rules).${client.fit.caution ? ` ${client.fit.caution.text}` : ""}`);
    } else if (clientFit < 55) {
      level = Math.max(level, 1);
      parts.push(`It fits ${client.name} at ${clientFit}% (${clientRules} rules).${client.fit.caution ? ` ${client.fit.caution.text}` : ""}`);
    } else {
      parts.push(`It fits ${client.name} at ${clientFit}% (${clientRules} rules).`);
    }
  }
  return { asset_id: image.id, risk: level === 2 ? "high" : level === 1 ? "medium" : "low", reason: parts.join(" ") || "Nothing on record points to a rejection.", evidence };
}

// ---------------------------------------------------------------------------
// E16 What is moving (the workspace's own saves only)
// ---------------------------------------------------------------------------

export const TREND = { recentDays: 30, minRecent: 8, minBefore: 8, minCount: 3, minLift: 0.2 } as const;

export interface SavedImage {
  id: string;
  created_at: string | Date;
  terms: string[];
}
export interface RisingTerm {
  term: string;
  recent: number;
  recent_n: number;
  before: number;
  before_n: number;
  asset_ids: string[];
}
export interface TrendReport {
  enough: boolean;
  recent_n: number;
  before_n: number;
  rising: RisingTerm[];
  note: string;
}

const DULL = new Set(["image", "photo", "landscape", "portrait", "square", "scene", "detailed", "background"]);

/** Terms whose share of the last 30 days of saves is clearly above their share before. */
export function risingTerms(saves: SavedImage[], now: Date = new Date()): TrendReport {
  const cut = now.getTime() - TREND.recentDays * 86_400_000;
  const recent = saves.filter((s) => new Date(s.created_at).getTime() >= cut);
  const before = saves.filter((s) => new Date(s.created_at).getTime() < cut);
  if (recent.length < TREND.minRecent || before.length < TREND.minBefore) {
    return { enough: false, recent_n: recent.length, before_n: before.length, rising: [], note: `Not enough yet: ${recent.length} save${recent.length === 1 ? "" : "s"} in the last ${TREND.recentDays} days and ${before.length} before (needs ${TREND.minRecent} and ${TREND.minBefore}).` };
  }
  const count = (list: SavedImage[]) => {
    const m = new Map<string, string[]>();
    for (const s of list) for (const t of new Set(s.terms.map((x) => x.trim().toLowerCase()).filter((x) => x.length >= 3 && !DULL.has(x)))) (m.get(t) ?? m.set(t, []).get(t)!).push(s.id);
    return m;
  };
  const r = count(recent);
  const b = count(before);
  const rising: RisingTerm[] = [];
  for (const [term, ids] of r) {
    const was = b.get(term)?.length ?? 0;
    if (ids.length >= TREND.minCount && ids.length / recent.length - was / before.length >= TREND.minLift) rising.push({ term, recent: ids.length, recent_n: recent.length, before: was, before_n: before.length, asset_ids: ids.slice(0, 6) });
  }
  rising.sort((x, y) => y.recent / y.recent_n - y.before / y.before_n - (x.recent / x.recent_n - x.before / x.before_n));
  return { enough: true, recent_n: recent.length, before_n: before.length, rising: rising.slice(0, 6), note: rising.length ? "" : `Nothing is clearly moving: no term gained ${Math.round(TREND.minLift * 100)} points of share in the last ${TREND.recentDays} days.` };
}
