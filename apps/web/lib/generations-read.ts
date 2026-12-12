import "server-only";
import { asUser } from "./db";
import { withUrls, type AssetRow } from "./assets";
import { opsLabel, type EditOp } from "./editor/ops";

export interface GenerationView {
  id: string;
  workspace_id: string;
  board_id: string | null;
  campaign_id: string | null;
  kind: string;
  mode: string;
  prompt: string;
  final_prompt: string;
  negative_prompt: string | null;
  size_preset: string | null;
  width: number;
  height: number;
  num_outputs: number;
  status: "queued" | "running" | "done" | "failed";
  error: string | null;
  credits_used: number;
  created_at: Date;
  finished_at: Date | null;
  outputs: (OutputAsset & {
    brand_match: number | null; flagged: boolean; rating: string | null; review: { note: string; defects: string[]; refined: boolean } | null;
    /** 1 = closest to the taste among this generation's drafts; null when there is nothing to rank by. */
    rank: number | null;
    /** In words, what the rank rests on (the review's note, or the measured palette and look match). */
    rank_reason: string | null;
    /** Defects from the review and from the local checks (lib/editor/checks.ts). */
    defects: string[];
  })[];
  /** Drafts the review's retry replaced: kept, shown under "More drafts". */
  alternates: OutputAsset[];
  /** Which model ran and why (lib/editor/router.ts). */
  model: string | null;
  route: { reason: string; warnings: string[] } | null;
  creativity: number | null;
  /** Started from the image editor: its result is a version of `editor.root_asset_id`. */
  editor: { root_asset_id: string; parent_asset_id: string; label: string; candidates: number | null } | null;
}
type OutputAsset = Pick<AssetRow, "id" | "width" | "height" | "palette" | "tags" | "caption"> & { url: string; thumb_url: string };

interface ScoreRow { asset_id: string; score?: number; embedding_score?: number | null; palette_score?: number; flagged: boolean; critic?: { note: string; defects: string[]; refined?: boolean }; local_defects?: string[] }
type Row = Omit<GenerationView, "outputs" | "mode" | "alternates" | "route" | "creativity" | "editor"> & {
  output_asset_ids: string[];
  params: { mode?: string; alt_asset_ids?: string[]; route?: { reason: string; warnings: string[] }; creativity?: number; editor?: { root_asset_id: string; parent_asset_id: string; ops: EditOp[]; candidates?: number } };
  scores: ScoreRow[] | null;
};

const pct = (n: number) => `${Math.round(n * 100)}%`;
/** Why a draft ranks where it does, from what was actually measured. Exported for tests. */
export function rankReason(s: ScoreRow | undefined): string | null {
  if (!s) return null;
  if (s.critic?.note) return `Review: ${s.critic.note}`;
  const parts = [s.embedding_score != null ? `overall look ${pct(s.embedding_score)}` : "", s.palette_score != null ? `palette ${pct(s.palette_score)}` : ""].filter(Boolean);
  return parts.length ? `Measured against your taste: ${parts.join(", ")}.` : null;
}

/** Rank by score, best first; ties keep their order. Null when fewer than two drafts have a score. */
export function rankDrafts(scores: { asset_id: string; score?: number | null }[]): Map<string, number> {
  const scored = scores.filter((s): s is { asset_id: string; score: number } => typeof s.score === "number");
  if (scored.length < 2) return new Map();
  return new Map([...scored].sort((a, b) => b.score - a.score).map((s, i) => [s.asset_id, i + 1]));
}

/** Generations with their output images (signed URLs) and the caller's current rating per output. */
export async function readGenerations(userId: string, where: { id?: string; workspaceId?: string; campaignId?: string; limit?: number }): Promise<GenerationView[]> {
  return asUser(userId, async (tx) => {
    const rows = await tx<Row[]>`
      select id, workspace_id, board_id, campaign_id, kind, params, prompt, final_prompt, negative_prompt, size_preset, width, height,
        num_outputs, status, error, credits_used, created_at, finished_at, output_asset_ids, scores, model
      from generations
      where true
        ${where.id ? tx`and id = ${where.id}` : tx``}
        ${where.workspaceId ? tx`and workspace_id = ${where.workspaceId}` : tx``}
        ${where.campaignId ? tx`and campaign_id = ${where.campaignId}` : tx``}
      order by created_at desc limit ${where.limit ?? 50}`;
    const ids = rows.flatMap((r) => [...(r.output_asset_ids ?? []), ...(r.params?.alt_asset_ids ?? [])]);
    const assets = ids.length
      ? await withUrls(await tx<(Pick<AssetRow, "id" | "width" | "height" | "palette" | "tags" | "caption" | "storage_path" | "thumb_path" | "hotlink_url"> & { brand_match: number | null })[]>`
          select id, width, height, palette, tags, caption, storage_path, thumb_path, hotlink_url, brand_match from assets where id = any(${ids}::uuid[]) and status = 'active'`)
      : [];
    const ratings = ids.length
      ? await tx<{ asset_id: string; rating: string }[]>`
          select distinct on (asset_id) asset_id, rating from taste_feedback where asset_id = any(${ids}::uuid[]) and user_id = ${userId} order by asset_id, created_at desc`
      : [];
    const byId = new Map(assets.map((a) => [a.id, a]));
    const rated = new Map(ratings.map((r) => [r.asset_id, r.rating]));
    const strip = (id: string) => {
      const a = byId.get(id);
      if (!a) return null;
      const { storage_path: _s, thumb_path: _t, hotlink_url: _h, media_url: _m, ...rest } = a;
      return rest;
    };
    return rows.map(({ output_asset_ids, params, scores, ...g }) => {
      const ranks = rankDrafts(scores ?? []);
      return {
        ...g,
        mode: params?.mode ?? g.kind,
        route: params?.route ?? null,
        creativity: params?.creativity ?? null,
        editor: params?.editor ? { root_asset_id: params.editor.root_asset_id, parent_asset_id: params.editor.parent_asset_id, label: opsLabel(params.editor.ops ?? []), candidates: params.editor.candidates ?? null } : null,
        alternates: (params?.alt_asset_ids ?? []).flatMap((id) => {
          const a = strip(id);
          if (!a) return [];
          const { brand_match: _b, ...rest } = a;
          return [rest];
        }),
        outputs: (output_asset_ids ?? []).flatMap((id) => {
          const rest = strip(id);
          if (!rest) return [];
          const s = scores?.find((x) => x.asset_id === id);
          const review = s?.critic ? { note: s.critic.note, defects: s.critic.defects, refined: Boolean(s.critic.refined) } : null;
          const defects = [...new Set([...(s?.critic?.defects ?? []), ...(s?.local_defects ?? [])])];
          return [{ ...rest, flagged: s?.flagged ?? false, rating: rated.get(id) ?? null, review, rank: ranks.get(id) ?? null, rank_reason: rankReason(s), defects }];
        }),
      };
    });
  });
}
