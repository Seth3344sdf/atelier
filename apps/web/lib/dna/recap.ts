import "server-only";
/**
 * Monthly recap (B17) and Wrapped (B18): what a workspace saved, approved and made in a period,
 * how its taste profile moved, and its top colours. One engine for both.
 *
 * Everything is read as the signed-in person through Row Level Security, from this workspace only.
 * `page` figures use the whole library (the page is private to the workspace). `card` holds what a
 * share card may show: colours and pictures from owned, generated and CC0 images only. Saved
 * third-party images and hotlinked stock never reach a card, not even as colours.
 */
import { asUser } from "../db";
import type { AssetRow } from "../assets";
import type { PaletteColour } from "./profile";
import { enoughActivity, isShareable, monthKey, profileShift, topColours, type Period, type ProfileShift, type RecapCounts, type VersionLike } from "./recap-logic";

export interface Recap {
  period: Period;
  counts: RecapCounts;
  enough: boolean;
  colours: PaletteColour[];
  topTags: { tag: string; n: number }[];
  shift: ProfileShift;
  /** Year recaps: activity per month, busiest first is `busiest`. */
  months: { key: string; n: number }[];
  busiest: string | null;
  card: {
    colours: PaletteColour[];
    /** Assets that may be shown outside the workspace (owned, generated, CC0). */
    assets: Pick<AssetRow, "id" | "storage_path" | "hotlink_url" | "mime" | "thumb_path">[];
    excluded: number;
  };
}

interface AssetLite extends Pick<AssetRow, "id" | "storage_path" | "hotlink_url" | "mime" | "thumb_path"> {
  origin: string;
  license: string;
  palette: { hex: string; proportion: number }[] | null;
  tags: string[];
  created_at: Date;
}

export async function recapFor(userId: string, workspaceId: string, period: Period): Promise<Recap> {
  return asUser(userId, async (tx) => {
    const assets = await tx<AssetLite[]>`
      select id, origin, license, palette, tags, storage_path, thumb_path, hotlink_url, mime, created_at from assets
      where workspace_id = ${workspaceId} and status = 'active' and created_at >= ${period.from} and created_at < ${period.to}
      order by created_at desc limit 5000`;
    const feedback = await tx<{ rating: string; n: number }[]>`
      select rating, count(*)::int as n from taste_feedback
      where workspace_id = ${workspaceId} and created_at >= ${period.from} and created_at < ${period.to} group by rating`;
    const [exp] = await tx<{ n: number }[]>`
      select count(*)::int as n from exports where workspace_id = ${workspaceId} and status = 'done' and created_at >= ${period.from} and created_at < ${period.to}`;
    const favourites = await tx<{ asset_id: string }[]>`
      select distinct asset_id from taste_feedback
      where workspace_id = ${workspaceId} and rating in ('favorite','approved') and asset_id is not null and created_at >= ${period.from} and created_at < ${period.to}
      limit 200`;
    const versions = await tx<(VersionLike & { created_at: Date })[]>`
      select p.version, p.mood, p.palette, p.created_at from taste_profiles p
      join taste_tracks t on t.id = p.track_id and t.is_default
      where p.workspace_id = ${workspaceId} and p.created_at < ${period.to} order by p.created_at`;

    const made = assets.filter((a) => a.origin === "generated" || a.origin === "edited");
    const uploaded = assets.filter((a) => a.origin === "upload");
    const saved = assets.filter((a) => !made.includes(a) && a.origin !== "upload");
    const rating = (r: string) => feedback.find((f) => f.rating === r)?.n ?? 0;
    const counts: RecapCounts = { saved: saved.length, uploaded: uploaded.length, made: made.length, approved: rating("approved"), rejected: rating("rejected"), favourites: rating("favorite"), exported: exp?.n ?? 0 };

    const tagCount = new Map<string, number>();
    for (const a of assets) for (const t of a.tags ?? []) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
    const topTags = [...tagCount.entries()].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([tag, n]) => ({ tag, n }));

    const before = versions.filter((v) => v.created_at < period.from).at(-1) ?? null;
    const after = versions.at(-1) ?? null;
    const inPeriod = versions.filter((v) => v.created_at >= period.from).length;

    const perMonth = new Map<string, number>();
    for (const a of assets) perMonth.set(monthKey(a.created_at), (perMonth.get(monthKey(a.created_at)) ?? 0) + 1);
    const months = [...perMonth.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, n]) => ({ key, n }));
    const busiest = months.length ? [...months].sort((a, b) => b.n - a.n)[0]!.key : null;

    const shareable = assets.filter(isShareable);
    const liked = new Set(favourites.map((f) => f.asset_id));
    // Pictures for the card: ones the workspace rated up first, then its newest own images.
    const cardAssets = [...shareable.filter((a) => liked.has(a.id)), ...shareable.filter((a) => !liked.has(a.id))].slice(0, 4);
    return {
      period,
      counts,
      enough: enoughActivity(counts),
      colours: topColours(assets),
      topTags,
      shift: profileShift(before, after, inPeriod),
      months,
      busiest,
      card: {
        colours: topColours(shareable),
        assets: cardAssets.map(({ id, storage_path, hotlink_url, mime, thumb_path }) => ({ id, storage_path, hotlink_url, mime, thumb_path })),
        excluded: assets.length - shareable.length,
      },
    };
  });
}
