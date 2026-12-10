import "server-only";
import { asUser } from "../db";
import { withUrls, type AssetRow } from "../assets";
import { activeTaste, tasteHistory, type TasteProfile } from "./repo";
import { loraTrainer } from "./lora";

export type PublicTaste = Omit<TasteProfile, "centroid">;

function strip(t: TasteProfile): PublicTaste {
  const { centroid: _c, ...rest } = t;
  void _c;
  return rest;
}

/** Everything the Taste page needs, read through RLS. */
export async function tasteOverview(userId: string, workspaceId: string) {
  return asUser(userId, async (tx) => {
    const active = await activeTaste(workspaceId, tx);
    const history = await tasteHistory(workspaceId, tx);
    const refs = active?.reference_asset_ids.length
      ? await withUrls(await tx<Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url" | "caption" | "origin">[]>`
          select id, storage_path, thumb_path, hotlink_url, caption, origin from assets where id = any(${active.reference_asset_ids}::uuid[]) and status = 'active'`)
      : [];
    const order = new Map((active?.reference_asset_ids ?? []).map((id, i) => [id, i]));
    refs.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const [fb] = await tx<{ approved: number; rejected: number; favorite: number }[]>`
      select count(*) filter (where rating = 'approved')::int as approved, count(*) filter (where rating = 'rejected')::int as rejected,
        count(*) filter (where rating = 'favorite')::int as favorite from taste_feedback where workspace_id = ${workspaceId}`;
    const pending = await tx<{ n: number }[]>`select count(*)::int as n from jobs where workspace_id = ${workspaceId} and type = 'rebuildTaste' and status in ('queued','running')`;
    return {
      active: active ? strip(active) : null,
      history: history.map((h) => ({ id: h.id, version: h.version, source: h.source, is_active: h.is_active, created_at: h.created_at, source_asset_count: h.source_asset_count })),
      references: refs.map((r) => ({ id: r.id, thumb_url: r.thumb_url, caption: r.caption, origin: r.origin })),
      feedback: fb ?? { approved: 0, rejected: 0, favorite: 0 },
      rebuilding: (pending[0]?.n ?? 0) > 0,
      lora: { enabled: loraTrainer.enabled, eligible: loraTrainer.enabled ? (await loraTrainer.eligibleAssetIds(workspaceId)).length : null },
    };
  });
}
