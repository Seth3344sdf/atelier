/**
 * Per-profile settings (taste_tracks.settings). Pure, safe on the client.
 *
 *   weights               overrides of the default signal weight table (lib/taste/weights.ts), in points
 *   experimentation       0 to 1: how much recommendations favour the unfamiliar over the proven
 *   drift                 the last decision on a "your taste is moving" notice (keep / not now)
 *   dismissed_conflicts   conflicts someone chose to live with
 *
 * Always read stored settings through parseSettings: rows may be empty or hand-edited.
 */
import { z } from "zod";
import { SIGNAL_KINDS, type SignalKind } from "./model";
import { WEIGHT_BOUNDS, type WeightOverrides } from "./weights";

export const DEFAULT_EXPERIMENTATION = 0.2;

const weightsSchema = z.record(z.string(), z.number().finite()).transform((raw) => {
  const out: WeightOverrides = {};
  for (const k of SIGNAL_KINDS) {
    const v = raw[k];
    if (typeof v !== "number") continue;
    const [lo, hi] = WEIGHT_BOUNDS[k];
    out[k] = Math.round(Math.max(lo, Math.min(hi, v)) * 100) / 100;
  }
  return out;
});

export const driftDecisionSchema = z.object({
  decision: z.enum(["keep", "snooze"]),
  /** What the notice said when the decision was made; a different drift shows again. */
  signature: z.string().max(200),
  at: z.string(),
  /** For "not now": when the notice may return. */
  until: z.string().nullable().default(null),
});
export type DriftDecision = z.infer<typeof driftDecisionSchema>;

export const trackSettingsSchema = z.object({
  weights: weightsSchema.default({}),
  experimentation: z.number().min(0).max(1).default(DEFAULT_EXPERIMENTATION),
  drift: driftDecisionSchema.nullable().default(null),
  dismissed_conflicts: z.array(z.string().max(80)).max(200).default([]),
});
export type TrackSettings = z.infer<typeof trackSettingsSchema>;

export function parseSettings(raw: unknown): TrackSettings {
  const p = trackSettingsSchema.safeParse(raw ?? {});
  return p.success ? p.data : trackSettingsSchema.parse({});
}

/** The kinds people can tune, in the order the settings table shows them. */
export const TUNABLE_KINDS: SignalKind[] = [
  "favourite", "approve", "export", "save", "duel_win", "edit_accept", "region_like", "engage", "view", "skip", "reject", "dislike",
];
