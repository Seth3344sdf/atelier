import "server-only";
/**
 * Reading taste profile versions.
 *
 *   activeTaste(workspaceId, tx?, trackId?)   the current version: of the workspace's default brand
 *                                             track, or of `trackId` when given
 *   tasteById(profileId)                      one exact version
 *   tasteHistory(workspaceId, tx, trackId?)   the versions of one track, newest first
 *
 * A version belongs to a track (lib/taste/tracks.ts). Reads through `tx` obey Row Level Security,
 * so a personal track's versions are only returned to its owner.
 */
import { serviceDb, parseVector, type TxSql } from "../db";
import type { StoredTasteGrammar, TastePaletteEntry } from "@atelier/shared";
import { parseDimensions, type TasteDimensions } from "./model";

export interface TasteProfile {
  id: string;
  workspace_id: string;
  track_id: string;
  version: number;
  /** Current version of the workspace's default track (the meaning it always had). */
  is_active: boolean;
  /** Current version of its own track. */
  track_active: boolean;
  source: "auto" | "edit" | "seed" | "blend";
  palette: TastePaletteEntry[];
  composition: { rules?: string[]; observed?: { term: string; weight: number }[] };
  typography: { fonts?: { family: string; role?: string }[]; observed?: string[] };
  mood: { term: string; weight: number }[];
  subjects: { term: string; weight: number }[];
  lighting: { rules?: string[]; observed?: { term: string; weight: number }[] };
  style_brief: string;
  negative_brief: string;
  centroid: number[] | null;
  reference_asset_ids: string[];
  source_asset_count: number;
  /** Claude's visual grammar (taste harness v2); null for heuristic profiles. */
  grammar: StoredTasteGrammar | null;
  /** The six dimensions with their rules; null for versions made before they existed. */
  dimensions: TasteDimensions | null;
  change_note: string | null;
  created_at: Date;
  /** The version this one was made from (null for the first). */
  parent_id: string | null;
  /** What triggered it: rebuild | edit | restore | seed | blend | drift_update | conflict_resolution. */
  change_reason: string | null;
  /** How this version ranks held-out picks (lib/taste/timeline.ts evaluateVersion); null until evaluated. */
  evaluation: { pairs: number; correct: number; evaluated_at: string } | null;
  /** The track's translations into four fields (lib/taste/translate.ts); the prompt assembler reads them. */
  translations: unknown;
}

type Row = Omit<TasteProfile, "centroid" | "dimensions"> & { centroid_embedding: string | null; dimensions: unknown };

const COLS = `id, workspace_id, track_id, version, is_active, track_active, source, palette, composition, typography, mood, subjects, lighting,
  style_brief, negative_brief, centroid_embedding::text as centroid_embedding, reference_asset_ids, source_asset_count, grammar, dimensions,
  change_note, created_at, parent_id, change_reason, evaluation,
  (select k.translations from taste_tracks k where k.id = taste_profiles.track_id) as translations`;

function map(r: Row): TasteProfile {
  const { centroid_embedding, dimensions, ...rest } = r;
  return { ...rest, centroid: parseVector(centroid_embedding), dimensions: parseDimensions(dimensions) };
}

export async function activeTaste(workspaceId: string, tx?: TxSql | null, trackId?: string | null): Promise<TasteProfile | null> {
  const q = tx ?? serviceDb();
  const rows = trackId
    ? await q.unsafe<Row[]>(`select ${COLS} from taste_profiles where workspace_id = $1 and track_id = $2 and track_active`, [workspaceId, trackId])
    : await q.unsafe<Row[]>(`select ${COLS} from taste_profiles where workspace_id = $1 and is_active`, [workspaceId]);
  return rows[0] ? map(rows[0]) : null;
}

export async function tasteById(profileId: string, tx?: TxSql | null): Promise<TasteProfile | null> {
  const q = tx ?? serviceDb();
  const rows = await q.unsafe<Row[]>(`select ${COLS} from taste_profiles where id = $1`, [profileId]);
  return rows[0] ? map(rows[0]) : null;
}

export async function tasteHistory(workspaceId: string, tx: TxSql, trackId?: string | null): Promise<TasteProfile[]> {
  const rows = trackId
    ? await tx.unsafe<Row[]>(`select ${COLS} from taste_profiles where workspace_id = $1 and track_id = $2 order by version desc limit 50`, [workspaceId, trackId])
    : await tx.unsafe<Row[]>(
        `select ${COLS} from taste_profiles where workspace_id = $1
           and track_id = (select id from taste_tracks where workspace_id = $1 and is_default) order by version desc limit 50`,
        [workspaceId],
      );
  return rows.map(map);
}
