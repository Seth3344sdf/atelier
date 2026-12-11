import "server-only";
import { asUser } from "./db";
import { withUrls, type AssetRow } from "./assets";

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
  outputs: (Pick<AssetRow, "id" | "width" | "height" | "palette" | "tags" | "caption"> & { url: string; thumb_url: string; brand_match: number | null; flagged: boolean; rating: string | null; review: { note: string; defects: string[]; refined: boolean } | null })[];
}

type Row = Omit<GenerationView, "outputs" | "mode"> & { output_asset_ids: string[]; params: { mode?: string }; scores: { asset_id: string; flagged: boolean; critic?: { note: string; defects: string[]; refined?: boolean } }[] | null };

/** Generations with their output images (signed URLs) and the caller's current rating per output. */
export async function readGenerations(userId: string, where: { id?: string; workspaceId?: string; campaignId?: string; limit?: number }): Promise<GenerationView[]> {
  return asUser(userId, async (tx) => {
    const rows = await tx<Row[]>`
      select id, workspace_id, board_id, campaign_id, kind, params, prompt, final_prompt, negative_prompt, size_preset, width, height,
        num_outputs, status, error, credits_used, created_at, finished_at, output_asset_ids, scores
      from generations
      where true
        ${where.id ? tx`and id = ${where.id}` : tx``}
        ${where.workspaceId ? tx`and workspace_id = ${where.workspaceId}` : tx``}
        ${where.campaignId ? tx`and campaign_id = ${where.campaignId}` : tx``}
      order by created_at desc limit ${where.limit ?? 50}`;
    const ids = rows.flatMap((r) => r.output_asset_ids ?? []);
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
    return rows.map(({ output_asset_ids, params, scores, ...g }) => ({
      ...g,
      mode: params?.mode ?? g.kind,
      outputs: (output_asset_ids ?? []).flatMap((id) => {
        const a = byId.get(id);
        if (!a) return [];
        const { storage_path: _s, thumb_path: _t, hotlink_url: _h, ...rest } = a;
        const s = scores?.find((x) => x.asset_id === id);
        const review = s?.critic ? { note: s.critic.note, defects: s.critic.defects, refined: Boolean(s.critic.refined) } : null;
        return [{ ...rest, flagged: s?.flagged ?? false, rating: rated.get(id) ?? null, review }];
      }),
    }));
  });
}
