import "server-only";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { asUser } from "./db";
import { HttpError, notFound } from "./http";
import { ASSET_COLUMNS, withUrls, type AssetRow } from "./assets";

export interface BoardSummary {
  id: string;
  name: string;
  description: string | null;
  is_moodboard: boolean;
  is_template: boolean;
  /** Images that sit only on excluded boards do not feed taste rebuilds. */
  exclude_from_taste: boolean;
  updated_at: Date;
  item_count: number;
  covers: string[];
  description_source: "claude" | "local" | "manual" | null;
  visibility: "workspace" | "private";
  folder_id: string | null;
  archived_at: Date | null;
  deleted_at: Date | null;
  created_by: string | null;
  favourite: boolean;
  comment_count: number;
}

export type BoardScope = "active" | "archived" | "bin";

export async function listBoards(userId: string, workspaceId: string, scope: BoardScope = "active"): Promise<(Omit<BoardSummary, "covers"> & { cover_urls: string[] })[]> {
  const rows = await asUser(userId, (tx) => tx<(Omit<BoardSummary, "covers"> & { cover_ids: string[] })[]>`
    select b.id, b.name, b.description, b.description_source, b.is_moodboard, b.is_template, b.exclude_from_taste, b.updated_at,
      b.visibility, b.folder_id, b.archived_at, b.deleted_at, b.created_by,
      exists (select 1 from board_favourites f where f.board_id = b.id and f.user_id = ${userId}) as favourite,
      (select count(*)::int from board_comments c where c.board_id = b.id and c.resolved_at is null and c.parent_id is null) as comment_count,
      (select count(*)::int from board_items i where i.board_id = b.id and i.kind = 'image') as item_count,
      -- The chosen cover first, then the first images in layer order.
      coalesce((select array_agg(x.asset_id) from (select i.asset_id from board_items i join assets a on a.id = i.asset_id and a.status = 'active'
        where i.board_id = b.id and i.asset_id is not null group by i.asset_id order by (i.asset_id = b.cover_asset_id) desc, min(i.z) limit 4) x), '{}') as cover_ids
    from boards b where b.workspace_id = ${workspaceId} and not b.is_template
      and ${scope === "bin" ? tx`b.deleted_at is not null` : scope === "archived" ? tx`b.deleted_at is null and b.archived_at is not null` : tx`b.deleted_at is null and b.archived_at is null`}
    order by b.updated_at desc`);
  const allIds = [...new Set(rows.flatMap((r) => r.cover_ids))];
  const assets = allIds.length
    ? await asUser(userId, (tx) => tx<Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url">[]>`
        select id, storage_path, thumb_path, hotlink_url from assets where id = any(${allIds}::uuid[])`)
    : [];
  const urls = new Map((await withUrls(assets)).map((a) => [a.id, a.thumb_url]));
  return rows.map(({ cover_ids, ...r }) => ({ ...r, cover_urls: cover_ids.map((id) => urls.get(id)).filter((u): u is string => Boolean(u)) }));
}

/** The exclude-from-taste switch. False when the board is not in this workspace (or not visible to the user). */
export async function setBoardExcludedFromTaste(userId: string, workspaceId: string, boardId: string, exclude: boolean): Promise<boolean> {
  const rows = await asUser(userId, (tx) => tx`
    update boards set exclude_from_taste = ${exclude} where id = ${boardId} and workspace_id = ${workspaceId} returning id`);
  return rows.length > 0;
}

export const boardItemSchema = z.object({
  shape_id: z.string().min(1).max(100),
  kind: z.enum(["image", "note", "swatch", "frame", "generation_slot"]),
  asset_id: uuid.nullish(),
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().min(0),
  h: z.number().finite().min(0),
  rotation: z.number().finite().default(0),
  z: z.number().int().default(0),
  group_id: z.string().max(100).nullish(),
  note: z.string().max(5000).nullish(),
});

export const boardSaveSchema = z.object({
  /** tldraw document snapshot (store records). Bounded to keep rows sane. */
  snapshot: z.record(z.unknown()).refine((s) => JSON.stringify(s).length < 5_000_000, "board too large"),
  items: z.array(boardItemSchema).max(5000),
  /** Pending library placements (null shape_id) that the client has now materialised. */
  materialized: z.array(uuid).max(5000).default([]),
  /** The revision this browser last loaded or saved. When the server has moved on, the save is refused (409) unless `force`. */
  base_revision: z.number().int().min(0).optional(),
  force: z.boolean().default(false),
});

/** A save that would overwrite someone else's newer version of the board. */
export class BoardConflictError extends HttpError {
  constructor(public revision: number) {
    super(409, "board_conflict", "This board was changed somewhere else since you opened it.");
  }
}

/** Persist the tldraw snapshot and mirror shapes into board_items (queryable: library "board" filter, covers, campaigns). */
export async function saveBoard(userId: string, boardId: string, input: z.infer<typeof boardSaveSchema>): Promise<{ revision: number }> {
  return asUser(userId, async (tx) => {
    const [b] = await tx<{ id: string; workspace_id: string; revision: number; deleted_at: Date | null }[]>`select id, workspace_id, revision, deleted_at from boards where id = ${boardId} for update`;
    if (!b || b.deleted_at) throw notFound("Board not found");
    // No silent overwrite: a browser that loaded an older revision must choose what to keep.
    if (input.base_revision !== undefined && !input.force && b.revision !== input.base_revision) throw new BoardConflictError(b.revision);
    // Only keep asset references that belong to this workspace.
    const assetIds = [...new Set(input.items.map((i) => i.asset_id).filter((a): a is string => Boolean(a)))];
    const valid = assetIds.length
      ? new Set((await tx<{ id: string }[]>`select id from assets where id = any(${assetIds}::uuid[]) and workspace_id = ${b.workspace_id}`).map((r) => r.id))
      : new Set<string>();
    const items = input.items.map((i) => ({ ...i, asset_id: i.asset_id && valid.has(i.asset_id) ? i.asset_id : null }));
    await tx`update boards set tldraw_snapshot = ${tx.json(input.snapshot as never)}, updated_at = now(), revision = revision + 1, revision_by = ${userId} where id = ${boardId}`;
    const shapeIds = items.map((i) => i.shape_id);
    await tx`delete from board_items where board_id = ${boardId} and shape_id is not null and not (shape_id = any(${shapeIds}::text[]))`;
    if (input.materialized.length) await tx`delete from board_items where board_id = ${boardId} and shape_id is null and id = any(${input.materialized}::uuid[])`;
    for (const i of items) {
      await tx`insert into board_items (board_id, shape_id, kind, asset_id, x, y, w, h, rotation, z, group_id, note)
        values (${boardId}, ${i.shape_id}, ${i.kind}, ${i.asset_id ?? null}, ${i.x}, ${i.y}, ${i.w}, ${i.h}, ${i.rotation}, ${i.z}, ${i.group_id ?? null}, ${i.note ?? null})
        on conflict (board_id, shape_id) do update set kind = excluded.kind, asset_id = excluded.asset_id, x = excluded.x, y = excluded.y,
          w = excluded.w, h = excluded.h, rotation = excluded.rotation, z = excluded.z, group_id = excluded.group_id, note = excluded.note`;
    }
    return { revision: b.revision + 1 };
  });
}

export async function getBoard(userId: string, boardId: string) {
  return asUser(userId, async (tx) => {
    const [board] = await tx<{
      id: string; workspace_id: string; name: string; description: string | null; description_source: string | null; is_moodboard: boolean; is_template: boolean;
      tldraw_snapshot: Record<string, unknown> | null; updated_at: Date; visibility: "workspace" | "private"; view_mode: "canvas" | "grid"; folder_id: string | null;
      archived_at: Date | null; deleted_at: Date | null; revision: number; created_by: string | null; cover_asset_id: string | null;
      brief: Record<string, unknown> | null; identity: Record<string, unknown> | null;
    }[]>`
      select id, workspace_id, name, description, description_source, is_moodboard, is_template, tldraw_snapshot, updated_at, visibility, view_mode, folder_id,
        archived_at, deleted_at, revision, created_by, cover_asset_id, brief, identity from boards where id = ${boardId}`;
    if (!board) throw notFound("Board not found");
    const pending = await tx<{ id: string; asset_id: string }[]>`
      select id, asset_id from board_items where board_id = ${boardId} and shape_id is null and asset_id is not null order by z, id`;
    // Notes queued without a shape yet (seeded boards, templates): shown once, then saved as shapes.
    const pendingNotes = await tx<{ id: string; note: string }[]>`
      select id, note from board_items where board_id = ${boardId} and shape_id is null and kind = 'note' and coalesce(note, '') <> '' order by z, id`;
    // Every asset referenced by the snapshot or pending placements, with fresh signed URLs.
    const referenced = await tx<AssetRow[]>`
      select ${tx.unsafe(ASSET_COLUMNS)} from assets
      where workspace_id = ${board.workspace_id} and status = 'active'
        and id in (select asset_id from board_items where board_id = ${boardId} and asset_id is not null)`;
    return { board, pending, pending_notes: pendingNotes, assets: await withUrls(referenced) };
  });
}

// ---------------------------------------------------------------------------
// Presence fallback (when Supabase Realtime isn't configured): in-memory,
// per-process, 10s TTL. Fine for a single dev server; production uses Realtime.
// ---------------------------------------------------------------------------
interface Presence {
  userId: string;
  name: string;
  color: string;
  cursor: { x: number; y: number } | null;
  at: number;
}
const g = globalThis as unknown as { __atelierPresence?: Map<string, Map<string, Presence>> };
const presence = (g.__atelierPresence ??= new Map());

export function touchPresence(boardId: string, p: Omit<Presence, "at">): Presence[] {
  const now = Date.now();
  const room = presence.get(boardId) ?? new Map<string, Presence>();
  room.set(p.userId, { ...p, at: now });
  for (const [k, v] of room) if (now - v.at > 10_000) room.delete(k);
  presence.set(boardId, room);
  return [...room.values()].filter((v) => v.userId !== p.userId);
}
