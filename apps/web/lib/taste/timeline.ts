/**
 * The story of a profile: what changed between versions, in words. Pure, safe on the client.
 * Unit tested in tests/unit/taste-advanced.test.ts.
 *
 *   diffVersions(before, after)   colours and rules added and removed, brief and mood changes
 *   describeChange(diff)          one or two plain sentences for the timeline
 *   REASON_LABEL                  what triggered a version, in words
 *   evaluateVersion(version, pairs, images)   how often this version's brand match prefers the
 *                                 image that was really picked, over held-out comparisons
 */
import { hexDeltaE, type TastePaletteEntry } from "@atelier/shared";
import type { TasteImage } from "./features";
import { DIMENSIONS, DIMENSION_LABEL, type DimensionKey, type TasteDimensions } from "./model";
import type { Comparison } from "./preference-model";
import { brandMatch } from "./prompt";
import { sentenceList } from "./text";

export type ChangeReason = "rebuild" | "edit" | "restore" | "seed" | "blend" | "drift_update" | "conflict_resolution" | "translation";
export const REASON_LABEL: Record<ChangeReason, string> = {
  rebuild: "Learned from images and feedback",
  edit: "Edited by hand",
  restore: "An older version was restored",
  seed: "Started as a copy",
  blend: "Blended from other profiles",
  drift_update: "Updated after Atelier noticed your taste moving",
  conflict_resolution: "A conflict was settled",
  translation: "Translated",
};

export interface VersionLike {
  palette: TastePaletteEntry[];
  dimensions: TasteDimensions | null;
  style_brief: string;
  negative_brief: string;
  mood: { term: string }[];
}
export interface VersionDiff {
  coloursAdded: string[];
  coloursRemoved: string[];
  rules: Record<DimensionKey, { added: string[]; removed: string[] }>;
  briefChanged: boolean;
  avoidChanged: boolean;
  moodAdded: string[];
  moodRemoved: string[];
  /** Nothing at all differs. */
  same: boolean;
}

export function diffVersions(before: VersionLike | null, after: VersionLike): VersionDiff {
  const b = before ?? { palette: [], dimensions: null, style_brief: "", negative_brief: "", mood: [] };
  const near = (hex: string, list: TastePaletteEntry[]) => list.some((p) => hexDeltaE(p.hex, hex) < 8);
  const coloursAdded = after.palette.filter((p) => !near(p.hex, b.palette)).map((p) => p.hex.toLowerCase());
  const coloursRemoved = b.palette.filter((p) => !near(p.hex, after.palette)).map((p) => p.hex.toLowerCase());
  const rules = {} as VersionDiff["rules"];
  let ruleChanges = 0;
  for (const d of DIMENSIONS) {
    const was = b.dimensions?.[d].rules ?? [];
    const now = after.dimensions?.[d].rules ?? [];
    const norm = (s: string) => s.trim().toLowerCase();
    rules[d] = { added: now.filter((r) => !was.some((w) => norm(w) === norm(r))), removed: was.filter((r) => !now.some((n) => norm(n) === norm(r))) };
    ruleChanges += rules[d].added.length + rules[d].removed.length;
  }
  const moodWas = new Set(b.mood.map((m) => m.term.toLowerCase()));
  const moodNow = new Set(after.mood.map((m) => m.term.toLowerCase()));
  const moodAdded = [...moodNow].filter((m) => !moodWas.has(m));
  const moodRemoved = [...moodWas].filter((m) => !moodNow.has(m));
  const briefChanged = b.style_brief.trim() !== after.style_brief.trim();
  const avoidChanged = b.negative_brief.trim() !== after.negative_brief.trim();
  return {
    coloursAdded, coloursRemoved, rules, briefChanged, avoidChanged, moodAdded, moodRemoved,
    same: !coloursAdded.length && !coloursRemoved.length && !ruleChanges && !briefChanged && !avoidChanged && !moodAdded.length && !moodRemoved.length,
  };
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What changed, in one or two sentences. `first` is the first version of a profile. */
export function describeChange(diff: VersionDiff, first = false): string {
  if (first) {
    const ruleCount = DIMENSIONS.reduce((c, d) => c + diff.rules[d].added.length, 0);
    return `The first version: ${n(diff.coloursAdded.length, "colour", "colours")} and ${n(ruleCount, "rule", "rules")}.`;
  }
  if (diff.same) return "Nothing changed in the rules, colours or brief.";
  const parts: string[] = [];
  if (diff.coloursAdded.length || diff.coloursRemoved.length) {
    parts.push([
      diff.coloursAdded.length ? `added ${sentenceList(diff.coloursAdded.slice(0, 3).map((h) => h.toUpperCase()))}${diff.coloursAdded.length > 3 ? ` and ${diff.coloursAdded.length - 3} more` : ""}` : "",
      diff.coloursRemoved.length ? `dropped ${sentenceList(diff.coloursRemoved.slice(0, 3).map((h) => h.toUpperCase()))}${diff.coloursRemoved.length > 3 ? ` and ${diff.coloursRemoved.length - 3} more` : ""}` : "",
    ].filter(Boolean).join(" and ").replace(/^./, (c) => `Palette: ${c}`));
  }
  const dimParts = DIMENSIONS.filter((d) => diff.rules[d].added.length || diff.rules[d].removed.length).map((d) => {
    const r = diff.rules[d];
    return `${DIMENSION_LABEL[d].toLowerCase()} (${[r.added.length ? `${r.added.length} added` : "", r.removed.length ? `${r.removed.length} removed` : ""].filter(Boolean).join(", ")})`;
  });
  if (dimParts.length) parts.push(`Rules changed in ${sentenceList(dimParts)}`);
  if (diff.moodAdded.length) parts.push(`New mood words: ${sentenceList(diff.moodAdded.slice(0, 4))}`);
  if (diff.briefChanged) parts.push("The style brief was rewritten");
  if (diff.avoidChanged && !diff.briefChanged) parts.push("The avoid list changed");
  return `${parts.join(". ")}.`;
}

export interface VersionEvaluation {
  pairs: number;
  correct: number;
  evaluated_at: string;
}

/**
 * How well one version explains real choices: over held-out comparisons (never used to fit
 * anything), how often does brand match against THIS version prefer the image that was picked?
 * Returns null when there are no pairs both of whose images can be scored.
 */
export function evaluateVersion(version: { palette: TastePaletteEntry[]; centroid: number[] | null }, heldOut: Comparison[], images: Map<string, TasteImage>): VersionEvaluation | null {
  let pairs = 0;
  let correct = 0;
  const score = (img: TasteImage) => brandMatch({ embedding: img.embedding, palette: img.palette ?? [] }, { centroid: version.centroid, palette: version.palette }).score;
  for (const c of heldOut) {
    const w = images.get(c.winner);
    const l = images.get(c.loser);
    if (!w || !l) continue;
    pairs++;
    if (score(w) > score(l)) correct++;
  }
  return pairs ? { pairs, correct, evaluated_at: new Date().toISOString() } : null;
}
