/**
 * The creative director's vocabulary: what a direction is, how it is stored, and the thresholds
 * every "how sure are we" statement uses. Pure, safe on the client.
 */
import { z } from "zod";
import type { DimensionKey } from "../taste/model";

export const DIRECTION_KINDS = ["aligned", "variation", "experimental"] as const;
export type DirectionKind = (typeof DIRECTION_KINDS)[number];
export const KIND_LABEL: Record<DirectionKind, string> = {
  aligned: "Most aligned",
  variation: "Controlled variation",
  experimental: "Experimental",
};
export const KIND_NOTE: Record<DirectionKind, string> = {
  aligned: "Stays inside the profile's rules.",
  variation: "Keeps the profile and changes one thing on purpose.",
  experimental: "Breaks several rules to show what lies outside the profile.",
};

export const REC_GROUPS = ["composition", "materials", "lighting", "environments"] as const;
export type RecGroup = (typeof REC_GROUPS)[number];
export const REC_GROUP_LABEL: Record<RecGroup, string> = { composition: "Composition", materials: "Materials", lighting: "Lighting", environments: "Environments" };

const short = (max: number) => z.string().trim().min(1).max(max);

/** One recommendation, tied to the rule or the reference image it rests on. */
export const recommendationSchema = z.object({
  text: short(300),
  /** The exact rule this rests on, when it rests on a rule. */
  rule: z.string().max(300).nullable().default(null),
  dimension: z.string().max(20).nullable().default(null),
  /** The reference image this rests on, when it rests on an image. */
  asset_id: z.string().uuid().nullable().default(null),
});
export type Recommendation = z.infer<typeof recommendationSchema>;

/** A shot, with photography settings to start from (E11). */
export const shotSchema = z.object({
  title: short(80),
  description: short(400),
  lens: short(80),
  aperture: short(60),
  light_setup: short(240),
  time_of_day: short(80),
  styling: short(240),
});
export type Shot = z.infer<typeof shotSchema>;

export const departureSchema = z.object({
  /** The profile rule this direction steps away from. */
  rule: short(300),
  dimension: z.string().max(20).nullable().default(null),
  /** What the direction does instead. */
  instead: short(300),
});
export type Departure = z.infer<typeof departureSchema>;

export const directionContentSchema = z.object({
  name: short(80),
  idea: short(500),
  look: short(600),
  palette_use: short(400),
  /** Colours of the profile's palette this direction uses. */
  palette_hexes: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(8).default([]),
  shots: z.array(shotSchema).min(1).max(5),
  risk: short(600),
  recommendations: z.object({
    composition: z.array(recommendationSchema).max(4).default([]),
    materials: z.array(recommendationSchema).max(4).default([]),
    lighting: z.array(recommendationSchema).max(4).default([]),
    environments: z.array(recommendationSchema).max(4).default([]),
  }),
  /** Profile rules (exact text) this direction keeps. */
  follows: z.array(z.string().max(300)).max(40).default([]),
  departs: z.array(departureSchema).max(12).default([]),
});
export type DirectionContent = z.infer<typeof directionContentSchema>;

/** A brief holds at most this many directions (the first three, plus "three more" and "push further"). */
export const MAX_DIRECTIONS_PER_BRIEF = 12;

export type Confidence = "low" | "medium" | "high";
export const CONFIDENCE_LABEL: Record<Confidence, string> = { low: "Low confidence", medium: "Medium confidence", high: "High confidence" };

/** A fit score needs at least this many rules in the profile; below it the score is not shown. */
export const MIN_RULES_FOR_SCORE = 3;
/** Past approvals and rejections only move a score once there are this many of them. */
export const MIN_DECISIONS_FOR_HISTORY = 6;
/** Confidence is "high" from this many rules and this many past decisions. */
export const HIGH_CONFIDENCE = { rules: 8, decisions: 12 } as const;
/** How far past decisions can move a score, in points either way. */
export const HISTORY_SWING = 8;

export interface FitReasonLine {
  kind: "follows" | "departs" | "history" | "colour";
  text: string;
  rule?: string;
  dimension?: DimensionKey | null;
  /** How many past decisions this line counted. */
  n?: number;
}

export interface DirectionFit {
  /** 0 to 100, or null when the profile has fewer than MIN_RULES_FOR_SCORE rules. */
  score: number | null;
  confidence: Confidence;
  reasons: FitReasonLine[];
  /** What would change the recommendation (filled on the brief's recommended direction, and on the runner-up). */
  would_change: string[];
  basis: {
    /** Rules in the profile. */
    rules: number;
    followed: number;
    departed: number;
    approvals: number;
    rejections: number;
    /** What `compareTastes` makes of the direction against the profile, for inspection. */
    overlap_percent: number | null;
    /** Points added or removed by past decisions. */
    history_points: number;
  };
}

export interface DirectionView {
  id: string;
  brief_id: string;
  position: number;
  kind: DirectionKind;
  origin: "initial" | "more" | "push";
  parent_direction_id: string | null;
  source: "claude" | "local";
  content: DirectionContent;
  fit_score: number | null;
  fit: DirectionFit;
  recommended: boolean;
  created_at: string;
}

export interface BriefView {
  id: string;
  workspace_id: string;
  brief: string;
  track: { id: string; name: string; kind: string } | null;
  client_track: { id: string; name: string; kind: string } | null;
  context: { board_id?: string; campaign_id?: string; asset_id?: string };
  created_at: string;
  directions: DirectionView[];
  /** Where designer and client pull apart on these directions (E9); empty without a client profile. */
  disagreements: DisagreementPoint[];
}

export interface DisagreementPoint {
  dimension: DimensionKey;
  designer: string;
  client: string;
  why: string;
  /** The decision to make before production starts. */
  decide: string;
  /** Names of directions this point touches, with the side each takes. */
  touches: { direction: string; side: "designer" | "client" }[];
}

export const briefRequestSchema = z.object({
  workspace_id: z.string().uuid(),
  brief: z.string().trim().min(5, "Write a sentence or two").max(1000),
  track_id: z.string().uuid().nullable().optional(),
  client_track_id: z.string().uuid().nullable().optional(),
  context: z.object({ board_id: z.string().uuid().optional(), campaign_id: z.string().uuid().optional(), asset_id: z.string().uuid().optional() }).default({}),
});
export type BriefRequest = z.infer<typeof briefRequestSchema>;

export const briefActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("more") }),
  z.object({ action: z.literal("push"), direction_id: z.string().uuid() }),
]);
