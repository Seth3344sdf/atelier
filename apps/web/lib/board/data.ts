import "server-only";
/** Loads a board's images in the shape the insight logic reads, under the caller's Row Level Security. */
import sharp from "sharp";
import { asUser, parseVector, serviceDb, type TxSql } from "../db";
import { notFound } from "../http";
import { storage } from "../storage";
import type { InsightImage } from "./insight";

export interface BoardImage extends InsightImage {
  origin: string;
  license: string;
  storage_path: string | null;
  thumb_path: string | null;
  hotlink_url: string | null;
  attribution_text: string | null;
  source_page_url: string | null;
}
interface Row extends Omit<BoardImage, "embedding"> { e: string | null }
export const INSIGHT_COLS = `a.id, a.caption, a.tags, a.palette, a.analysis, a.embedding::text as e, a.phash, a.origin, a.license,
  a.storage_path, a.thumb_path, a.hotlink_url, a.attribution_text, a.source_page_url`;
export const toImage = ({ e, ...r }: Row): BoardImage => ({ ...r, embedding: parseVector(e) });

export interface BoardData {
  board: { id: string; workspace_id: string; name: string; description: string | null; created_by: string | null; visibility: string };
  /** Unique active images on the board, in layer order. */
  images: BoardImage[];
  /** One entry per placed image shape (an image placed twice appears twice). */
  placements: string[];
  notes: string[];
}

export async function loadBoardData(userId: string, boardId: string): Promise<BoardData> {
  return asUser(userId, async (tx) => {
    const [board] = await tx<BoardData["board"][]>`
      select id, workspace_id, name, description, created_by, visibility from boards where id = ${boardId} and deleted_at is null`;
    if (!board) throw notFound("Board not found");
    const items = await tx<{ asset_id: string | null; kind: string; note: string | null }[]>`
      select asset_id, kind, note from board_items where board_id = ${boardId} order by z, id`;
    const placements = items.filter((i) => i.kind === "image" && i.asset_id).map((i) => i.asset_id!);
    const ids = [...new Set(placements)];
    const rows = ids.length
      ? await tx<Row[]>`select ${tx.unsafe(INSIGHT_COLS)} from assets a where a.id = any(${ids}::uuid[]) and a.status = 'active'`
      : [];
    const byId = new Map(rows.map((r) => [r.id, toImage(r)]));
    const images = ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
    return { board, images, placements: placements.filter((id) => byId.has(id)), notes: items.filter((i) => i.kind === "note" && i.note?.trim()).map((i) => i.note!.trim()) };
  });
}

/** Library images that are not on the board, newest first, for recommendations and contrast. */
export async function loadCandidates(tx: TxSql, workspaceId: string, exclude: string[], limit = 400): Promise<BoardImage[]> {
  const rows = await tx<Row[]>`
    select ${tx.unsafe(INSIGHT_COLS)} from assets a
    where a.workspace_id = ${workspaceId} and a.status = 'active' and not a.is_logo and a.media_kind = 'image'
      and not (a.id = any(${exclude}::uuid[]))
    order by a.created_at desc limit ${limit}`;
  return rows.map(toImage);
}

/** 64-bit difference hash of an image: survives resizing and recompression. */
export async function dhash(buffer: Buffer): Promise<string> {
  const px = await sharp(buffer).rotate().greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
  let hex = "";
  for (let y = 0; y < 8; y++) {
    let byte = 0;
    // A bit is set only on a clear step up, so flat areas do not flip with compression noise.
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (px[y * 9 + x]! + 3 < px[y * 9 + x + 1]! ? 1 : 0);
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/** Fill in missing perceptual hashes (from the stored thumbnail) and remember them. Access is checked by the caller. */
export async function ensurePhashes(images: BoardImage[]): Promise<void> {
  for (const img of images) {
    if (img.phash) continue;
    const path = img.thumb_path ?? img.storage_path;
    if (!path) continue;
    try {
      img.phash = await dhash(await storage().get("assets", path));
      await serviceDb()`update assets set phash = ${img.phash} where id = ${img.id}`;
    } catch {
      // unreadable file: compared by embedding only
    }
  }
}
