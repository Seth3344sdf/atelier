import "server-only";
import { serviceDb, parseVector, type TxSql } from "../db";
import type { StoredTasteGrammar, TastePaletteEntry } from "@atelier/shared";

export interface TasteProfile {
  id: string;
  workspace_id: string;
  version: number;
  is_active: boolean;
  source: "auto" | "edit";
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
  created_at: Date;
}

type Row = Omit<TasteProfile, "centroid"> & { centroid_embedding: string | null };

const COLS = `id, workspace_id, version, is_active, source, palette, composition, typography, mood, subjects, lighting,
  style_brief, negative_brief, centroid_embedding::text as centroid_embedding, reference_asset_ids, source_asset_count, grammar, created_at`;

function map(r: Row): TasteProfile {
  const { centroid_embedding, ...rest } = r;
  return { ...rest, centroid: parseVector(centroid_embedding) };
}

export async function activeTaste(workspaceId: string, tx?: TxSql): Promise<TasteProfile | null> {
  const q = tx ?? serviceDb();
  const rows = await q.unsafe<Row[]>(`select ${COLS} from taste_profiles where workspace_id = $1 and is_active`, [workspaceId]);
  return rows[0] ? map(rows[0]) : null;
}

export async function tasteHistory(workspaceId: string, tx: TxSql): Promise<TasteProfile[]> {
  const rows = await tx.unsafe<Row[]>(`select ${COLS} from taste_profiles where workspace_id = $1 order by version desc limit 50`, [workspaceId]);
  return rows.map(map);
}
