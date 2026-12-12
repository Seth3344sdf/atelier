import "server-only";
import { asUser, toVector } from "./db";
import { ASSET_COLUMNS, withUrls, type AssetRow } from "./assets";
import { embeddingProvider } from "./providers/embedding";

export interface LibraryQuery {
  workspaceId: string;
  q?: string;
  tag?: string;
  origin?: string;
  license?: string;
  color?: string;
  boardId?: string;
  brandOwned?: boolean;
  /** Product photos only (is_product_photo). */
  product?: boolean;
  cursor?: string;
  limit?: number;
}

export type LibraryItem = AssetRow & { url: string; thumb_url: string; similarity?: number };

export async function listAssets(userId: string, q: LibraryQuery): Promise<{ items: LibraryItem[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(q.limit ?? 40, 1), 100);
  const [cAt, cId] = q.cursor ? q.cursor.split("|") : [null, null];
  const rows = await asUser(userId, async (tx) => {
    const text = q.q?.trim();
    return tx<AssetRow[]>`
      select ${tx.unsafe(ASSET_COLUMNS)} from assets
      where workspace_id = ${q.workspaceId} and status = 'active'
        ${text ? tx`and (search_tsv @@ websearch_to_tsquery('english', ${text}) or caption ilike ${`%${text}%`} or ${text.toLowerCase()} = any(tags))` : tx``}
        ${q.tag ? tx`and ${q.tag} = any(tags)` : tx``}
        ${q.origin ? tx`and origin = ${q.origin}` : tx``}
        ${q.license ? tx`and license = ${q.license}` : tx``}
        ${q.color ? tx`and ${q.color} = any(color_families)` : tx``}
        ${q.brandOwned ? tx`and is_brand_owned` : tx``}
        ${q.product ? tx`and is_product_photo` : tx``}
        ${q.boardId ? tx`and id in (select asset_id from board_items where board_id = ${q.boardId})` : tx``}
        ${cAt && cId ? tx`and (created_at, id) < (${new Date(cAt)}, ${cId}::uuid)` : tx``}
      order by created_at desc, id desc
      limit ${limit + 1}`;
  });
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: await withUrls(page),
    nextCursor: rows.length > limit && last ? `${last.created_at.toISOString()}|${last.id}` : null,
  };
}

/** Nearest neighbours by embedding (match_assets, RLS enforced). */
export async function similarAssets(userId: string, workspaceId: string, opts: { assetId?: string; text?: string; k?: number }): Promise<LibraryItem[]> {
  const k = Math.min(opts.k ?? 24, 100);
  let vector: string | null = null;
  if (opts.assetId) {
    const [r] = await asUser(userId, (tx) => tx<{ e: string | null }[]>`select embedding::text as e from assets where id = ${opts.assetId!} and workspace_id = ${workspaceId}`);
    vector = r?.e ?? null;
  } else if (opts.text) {
    const v = await embeddingProvider().embedText(opts.text, workspaceId);
    vector = v ? toVector(v) : null;
  }
  if (!vector) return [];
  const rows = await asUser(userId, (tx) =>
    tx<(AssetRow & { similarity: number })[]>`
      select ${tx.unsafe(ASSET_COLUMNS.split(",").map((c) => `a.${c.trim()}`).join(", "))}, m.similarity
      from match_assets(${workspaceId}::uuid, ${vector}::vector, ${k + 1}) m join assets a on a.id = m.id
      ${opts.assetId ? tx`where a.id <> ${opts.assetId}` : tx``}
      order by m.similarity desc`,
  );
  return withUrls(rows.slice(0, k));
}
