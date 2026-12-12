import "server-only";
/**
 * Taste advanced: the stable surface other tasks import.
 *
 *   import { compareTastes, explainFit } from "@/lib/taste/advanced";
 *
 *   compareTastes(a, b): TasteComparison
 *       Pure and synchronous. `a` and `b` are `ComparableTaste` ({ name, palette, dimensions, mood?,
 *       subjects?, centroid? }); build one from a stored version with `comparableOf(name, profile)`.
 *       Returns a percentage (null when `enough` is false), and per dimension the agreements,
 *       disagreements (with why) and what only one side has a view on.
 *
 *   compareTracks(userId, workspaceId, trackAId, trackBId): Promise<TrackComparison>
 *       The same for two taste tracks, read through Row Level Security: 404 unless both are
 *       visible to `userId`.
 *
 *   explainFit(image, track, opts?): Promise<FitExplanation>
 *       `image`: asset id or TasteImage. `track`: { workspaceId, trackId?, userId? }.
 *       2 to 3 reasons tied to named rules and colours, one caution, `source: "claude" | "local"`.
 *       Local by default (free); `opts.claude` spends one Claude request.
 *
 *   explainFitLocal(image, taste, model?) and rankRecommendations(...) are the pure versions.
 */
import { dimensionsOf } from "./dimensions";
import type { ComparableTaste } from "./compare";
import type { TasteProfile } from "./repo";

export { compareTastes, blendTastes } from "./compare";
export type { ComparableTaste, TasteComparison, DimensionComparison } from "./compare";
export { explainFitLocal } from "./explain";
export type { FitExplanation, FitReason, FitTaste } from "./explain";
export { explainFit, compareTracks, fitTasteOf } from "./insights";
export type { TrackComparison } from "./insights";
export { rankRecommendations } from "./rank";
export { predictDraftPick } from "./predict";
export type { TasteImage } from "./features";

/** A stored profile version as `compareTastes` wants it. */
export function comparableOf(name: string, p: TasteProfile): ComparableTaste {
  return { name, palette: p.palette, dimensions: dimensionsOf(p), mood: p.mood, subjects: p.subjects, centroid: p.centroid };
}
