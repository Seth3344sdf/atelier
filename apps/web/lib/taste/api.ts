import "server-only";
/**
 * What the Brand page reads, in one call, through Row Level Security.
 *
 *   tasteOverview(userId, workspaceId, trackId?)   the tracks the person can see, the selected track
 *        (default brand track when none is given), its current version with the six dimensions and
 *        example images, version history, signal counts, prediction accuracy, excluded boards.
 */
import { asUser } from "../db";
import { notFound } from "../http";
import { withUrls, type AssetRow } from "../assets";
import { activeTaste, tasteHistory, type TasteProfile } from "./repo";
import { loraTrainer } from "./lora";
import { listTracks } from "./tracks";
import { dimensionsOf, pickDimensionExamples, type ExampleCandidate } from "./dimensions";
import { ASPECT_DIMENSION, DIMENSIONS, type DimensionKey, type RegionAspect } from "./model";
import { predictionAccuracy } from "./accuracy";
import { signalCounts } from "./signals";
import { parseSettings } from "./settings";
import { resolveWeights } from "./weights";

export type PublicTaste = Omit<TasteProfile, "centroid">;

function strip(t: TasteProfile): PublicTaste {
  const { centroid: _c, ...rest } = t;
  void _c;
  return rest;
}

type Thumb = Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url" | "caption" | "origin">;

/** Everything the Brand page needs for one track, read through RLS. */
export async function tasteOverview(userId: string, workspaceId: string, trackId?: string | null) {
  const tracks = await listTracks(userId, workspaceId);
  const track = trackId ? tracks.find((t) => t.id === trackId) : tracks.find((t) => t.is_default);
  if (!track) throw notFound("Taste profile not found");
  return asUser(userId, async (tx) => {
    const active = await activeTaste(workspaceId, tx, track.id);
    const history = await tasteHistory(workspaceId, tx, track.id);
    const refs = active?.reference_asset_ids.length
      ? await withUrls(await tx<Thumb[]>`
          select id, storage_path, thumb_path, hotlink_url, caption, origin from assets where id = any(${active.reference_asset_ids}::uuid[]) and status = 'active'`)
      : [];
    const order = new Map((active?.reference_asset_ids ?? []).map((id, i) => [id, i]));
    refs.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

    const counts = await signalCounts(tx, track.id);
    const pending = track.is_default
      ? await tx<{ n: number }[]>`select count(*)::int as n from jobs where workspace_id = ${workspaceId} and type = 'rebuildTaste' and status in ('queued','running')`
      : [];

    // Example images per dimension: the version's references plus any image with a liked region.
    const dimensions = active ? dimensionsOf(active) : null;
    let examples = Object.fromEntries(DIMENSIONS.map((d) => [d, [] as { id: string; thumb_url: string; caption: string | null }[]])) as Record<DimensionKey, { id: string; thumb_url: string; caption: string | null }[]>;
    if (active && dimensions) {
      const liked = await tx<{ asset_id: string; aspects: RegionAspect[] }[]>`
        select asset_id, aspects from taste_signals where track_id = ${track.id} and kind = 'region_like' and asset_id is not null order by created_at desc limit 40`;
      const likedBy = new Map<string, DimensionKey[]>();
      for (const l of liked) likedBy.set(l.asset_id, [...new Set([...(likedBy.get(l.asset_id) ?? []), ...l.aspects.map((a) => ASPECT_DIMENSION[a]).filter(Boolean)])]);
      const ids = [...new Set([...active.reference_asset_ids, ...likedBy.keys()])];
      if (ids.length) {
        const rows = await tx<(Thumb & { palette: ExampleCandidate["palette"]; analysis: ExampleCandidate["analysis"] })[]>`
          select id, storage_path, thumb_path, hotlink_url, caption, origin, palette, analysis from assets where id = any(${ids}::uuid[]) and status = 'active'`;
        const pos = new Map(ids.map((id, i) => [id, i]));
        rows.sort((a, b) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0));
        const picked = pickDimensionExamples(rows.map((r) => ({ id: r.id, palette: r.palette, analysis: r.analysis, liked: likedBy.get(r.id) })), { dimensions, palette: active.palette });
        const withUrl = new Map((await withUrls(rows)).map((r) => [r.id, { id: r.id, thumb_url: r.thumb_url, caption: r.caption }]));
        examples = Object.fromEntries(DIMENSIONS.map((d) => [d, picked[d].flatMap((id) => (withUrl.get(id) ? [withUrl.get(id)!] : []))])) as typeof examples;
      }
    }

    const excludedBoards = await tx<{ id: string; name: string }[]>`
      select id, name from boards where workspace_id = ${workspaceId} and exclude_from_taste and not is_template order by name`;

    return {
      tracks: tracks.map((t) => ({ id: t.id, kind: t.kind, name: t.name, is_default: t.is_default, is_mine: t.owner_user_id === userId, learning_paused: t.learning_paused })),
      track: { id: track.id, kind: track.kind, name: track.name, is_default: track.is_default, locks: track.locks, learning_paused: track.learning_paused, blend: track.blend ?? null },
      weights: resolveWeights(parseSettings(track.settings).weights),
      active: active ? { ...strip(active), dimensions, dimensions_source: active.dimensions?.source ?? (active.grammar ? ("grammar" as const) : ("local" as const)) } : null,
      examples,
      history: history.map((h) => ({ id: h.id, version: h.version, source: h.source, is_active: h.track_active, created_at: h.created_at, source_asset_count: h.source_asset_count, change_note: h.change_note })),
      references: refs.map((r) => ({ id: r.id, thumb_url: r.thumb_url, caption: r.caption, origin: r.origin })),
      feedback: { approved: counts.approve ?? 0, rejected: counts.reject ?? 0, favorite: counts.favourite ?? 0 },
      signals: counts,
      accuracy: await predictionAccuracy(workspaceId, track.id, tx),
      excluded_boards: excludedBoards,
      rebuilding: (pending[0]?.n ?? 0) > 0,
      lora: { enabled: loraTrainer.enabled, eligible: loraTrainer.enabled ? (await loraTrainer.eligibleAssetIds(workspaceId)).length : null },
    };
  });
}
