import "server-only";
/** Board housekeeping: duplicate, archive, bin and restore, folders, favourites, sharing and export. */
import sharp from "sharp";
import JSZip from "jszip";
import { z } from "zod";
import { asUser } from "../db";
import { badRequest, HttpError, notFound } from "../http";
import { storage } from "../storage";
import { assertBoardQuota } from "../plan-limits";
import { isShareable } from "../reviews/eligibility";
import { createLink, MAX_LINK_IMAGES, onlyShareable, type CreatedLink } from "../reviews/links";
import { loadBoardData } from "./data";

// ---------------------------------------------------------------------------
// Duplicate
// ---------------------------------------------------------------------------
export async function duplicateBoard(userId: string, boardId: string): Promise<{ id: string }> {
  const d = await loadBoardData(userId, boardId);
  await assertBoardQuota(d.board.workspace_id);
  return asUser(userId, async (tx) => {
    const [copy] = await tx<{ id: string }[]>`
      insert into boards (workspace_id, name, description, description_source, tldraw_snapshot, is_moodboard, folder_id, visibility, view_mode, exclude_from_taste, created_by)
      select workspace_id, left(name, 73) || ' (copy)', description, description_source, tldraw_snapshot, is_moodboard, folder_id, visibility, view_mode, exclude_from_taste, ${userId}
      from boards where id = ${boardId} returning id`;
    if (!copy) throw notFound("Board not found");
    await tx`insert into board_items (board_id, asset_id, shape_id, kind, x, y, w, h, rotation, z, group_id, note)
      select ${copy.id}, asset_id, shape_id, kind, x, y, w, h, rotation, z, group_id, note from board_items where board_id = ${boardId}`;
    return copy;
  });
}

// ---------------------------------------------------------------------------
// Folders (nested)
// ---------------------------------------------------------------------------
export const MAX_FOLDER_DEPTH = 4;
export interface Folder { id: string; parent_id: string | null; name: string }

/** Depth of a folder (1 = top level), or Infinity when the chain loops. */
export function folderDepth(folders: Folder[], id: string | null): number {
  const byId = new Map(folders.map((f) => [f.id, f]));
  let depth = 0;
  const seen = new Set<string>();
  for (let cur = id; cur; cur = byId.get(cur)?.parent_id ?? null) {
    if (seen.has(cur)) return Infinity;
    seen.add(cur);
    depth++;
  }
  return depth;
}
/** Would moving `id` under `parentId` put a folder inside itself, or nest too deep? */
export function folderMoveProblem(folders: Folder[], id: string, parentId: string | null): string | null {
  if (parentId === id) return "A folder cannot sit inside itself";
  const byId = new Map(folders.map((f) => [f.id, f]));
  for (let cur = parentId; cur; cur = byId.get(cur)?.parent_id ?? null) if (cur === id) return "A folder cannot sit inside one of its own folders";
  const below = (f: string): number => 1 + Math.max(0, ...folders.filter((x) => x.parent_id === f).map((x) => below(x.id)));
  return folderDepth(folders, parentId) + below(id) > MAX_FOLDER_DEPTH ? `Folders nest up to ${MAX_FOLDER_DEPTH} levels` : null;
}

export const folderSchema = z.object({ workspace_id: z.string().uuid(), name: z.string().trim().min(1).max(80), parent_id: z.string().uuid().nullable().optional() });

export async function listFolders(userId: string, workspaceId: string): Promise<Folder[]> {
  return asUser(userId, (tx) => tx<Folder[]>`select id, parent_id, name from board_folders where workspace_id = ${workspaceId} order by name`);
}
export async function createFolder(userId: string, input: z.infer<typeof folderSchema>): Promise<Folder> {
  const all = await listFolders(userId, input.workspace_id);
  if (input.parent_id && !all.some((f) => f.id === input.parent_id)) throw notFound("Parent folder not found");
  if (folderDepth(all, input.parent_id ?? null) + 1 > MAX_FOLDER_DEPTH) throw badRequest(`Folders nest up to ${MAX_FOLDER_DEPTH} levels`);
  const [f] = await asUser(userId, (tx) => tx<Folder[]>`
    insert into board_folders (workspace_id, parent_id, name, created_by) values (${input.workspace_id}, ${input.parent_id ?? null}, ${input.name}, ${userId}) returning id, parent_id, name`);
  return f!;
}
export async function updateFolder(userId: string, workspaceId: string, id: string, patch: { name?: string; parent_id?: string | null }): Promise<void> {
  const all = await listFolders(userId, workspaceId);
  if (!all.some((f) => f.id === id)) throw notFound("Folder not found");
  if (patch.parent_id !== undefined) {
    if (patch.parent_id && !all.some((f) => f.id === patch.parent_id)) throw notFound("Parent folder not found");
    const problem = folderMoveProblem(all, id, patch.parent_id);
    if (problem) throw badRequest(problem);
  }
  await asUser(userId, async (tx) => {
    if (patch.name !== undefined) await tx`update board_folders set name = ${patch.name} where id = ${id} and workspace_id = ${workspaceId}`;
    if (patch.parent_id !== undefined) await tx`update board_folders set parent_id = ${patch.parent_id} where id = ${id} and workspace_id = ${workspaceId}`;
  });
}
/** Deleting a folder keeps its boards: they move to the top level (folder_id is set null by the database). */
export async function deleteFolder(userId: string, workspaceId: string, id: string): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`delete from board_folders where id = ${id} and workspace_id = ${workspaceId} returning id`);
  if (!rows.length) throw notFound("Folder not found");
}

export async function setFavourite(userId: string, boardId: string, on: boolean): Promise<void> {
  await asUser(userId, (tx) => on
    ? tx`insert into board_favourites (board_id, user_id) values (${boardId}, ${userId}) on conflict do nothing`
    : tx`delete from board_favourites where board_id = ${boardId} and user_id = ${userId}`);
}

// ---------------------------------------------------------------------------
// C11 Share for viewing, through the review-link system
// ---------------------------------------------------------------------------
export async function shareBoard(userId: string, boardId: string, opts: { passcode?: string; expires_in_days?: number; allow_comments?: boolean }): Promise<CreatedLink & { shared: number; left_out: number; not_included: number }> {
  const d = await loadBoardData(userId, boardId);
  const ids = d.images.map((i) => i.id);
  const ok = await onlyShareable([d.board.workspace_id], ids);
  if (!ok.length) throw new HttpError(422, "not_shareable", ids.length ? "None of this board's images can be shared: saved web images and hotlinked stock stay inside the workspace." : "Add images to the board before sharing it.");
  const chosen = ok.slice(0, MAX_LINK_IMAGES);
  const link = await createLink(userId, {
    workspace_id: d.board.workspace_id, title: d.board.name.slice(0, 120), message: d.board.description?.slice(0, 1000) || undefined, asset_ids: chosen,
    passcode: opts.passcode, expires_in_days: opts.expires_in_days, allow_comments: opts.allow_comments ?? true, allow_decisions: false, allow_download: false,
  });
  return { ...link, shared: chosen.length, left_out: ids.length - ok.length, not_included: ok.length - chosen.length };
}

// ---------------------------------------------------------------------------
// Export: a PNG of the layout, or a ZIP of the images that may leave the workspace
// ---------------------------------------------------------------------------
interface ExportItem {
  kind: string; x: number; y: number; w: number; h: number; note: string | null;
  asset_id: string | null; status: string | null; license: string | null; storage_path: string | null; thumb_path: string | null; hotlink_url: string | null;
  attribution_text: string | null; source_page_url: string | null; mime: string | null; caption: string | null;
}
async function exportItems(userId: string, boardId: string) {
  return asUser(userId, async (tx) => {
    const [board] = await tx<{ name: string }[]>`select name from boards where id = ${boardId} and deleted_at is null`;
    if (!board) throw notFound("Board not found");
    const items = await tx<ExportItem[]>`
      select i.kind, i.x, i.y, i.w, i.h, i.note, i.asset_id, a.status, a.license, a.storage_path, a.thumb_path, a.hotlink_url, a.attribution_text, a.source_page_url, a.mime, a.caption
      from board_items i left join assets a on a.id = i.asset_id
      where i.board_id = ${boardId} and i.shape_id is not null and i.kind in ('image', 'note', 'swatch', 'generation_slot') order by i.z`;
    return { board, items };
  });
}
const shareable = (i: ExportItem) => Boolean(i.asset_id) && isShareable({ id: i.asset_id!, status: i.status ?? "", license: i.license ?? "", storage_path: i.storage_path, hotlink_url: i.hotlink_url });
const safeName = (s: string) => s.replace(/[^\w\- ]+/g, "").trim().slice(0, 60) || "board";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const EXPORT_PNG_MAX_SIDE = 3200;
/** Scale and offset that fit the items' bounds into the export size. */
export function exportFrame(items: { x: number; y: number; w: number; h: number }[], maxSide = EXPORT_PNG_MAX_SIDE, pad = 48) {
  const minX = Math.min(...items.map((i) => i.x)), minY = Math.min(...items.map((i) => i.y));
  const maxX = Math.max(...items.map((i) => i.x + i.w)), maxY = Math.max(...items.map((i) => i.y + i.h));
  const scale = Math.min(1.5, (maxSide - pad * 2) / Math.max(1, maxX - minX, maxY - minY));
  return { scale, minX, minY, width: Math.max(1, Math.round((maxX - minX) * scale + pad * 2)), height: Math.max(1, Math.round((maxY - minY) * scale + pad * 2)), pad };
}

export async function exportBoardPng(userId: string, boardId: string): Promise<{ buffer: Buffer; filename: string; placeholders: number }> {
  const { board, items } = await exportItems(userId, boardId);
  const drawn = items.filter((i) => i.w > 0 && i.h > 0).slice(0, 400);
  if (!drawn.length) throw badRequest("There is nothing on this board to export yet");
  const f = exportFrame(drawn);
  const layers: sharp.OverlayOptions[] = [];
  let placeholders = 0;
  for (const i of drawn) {
    const left = Math.round((i.x - f.minX) * f.scale + f.pad), top = Math.round((i.y - f.minY) * f.scale + f.pad);
    const w = Math.max(2, Math.round(i.w * f.scale)), h = Math.max(2, Math.round(i.h * f.scale));
    if (i.kind === "note") {
      const text = esc((i.note ?? "").slice(0, 400));
      layers.push({ left, top, input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#fff4b8"/><text x="${10 * f.scale}" y="${24 * f.scale}" font-family="sans-serif" font-size="${Math.max(8, 14 * f.scale)}" fill="#1f1f1f">${text.slice(0, Math.max(8, Math.floor(w / (7.5 * f.scale))))}</text></svg>`) });
      continue;
    }
    if (i.kind === "swatch") {
      const hex = /^#[0-9a-fA-F]{6}$/.test(i.note ?? "") ? i.note! : "#888888";
      layers.push({ left, top, input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" rx="${6 * f.scale}" fill="${hex}"/></svg>`) });
      continue;
    }
    const path = i.asset_id && shareable(i) ? (w > 520 ? i.storage_path : i.thumb_path ?? i.storage_path) : null;
    let input: Buffer | null = null;
    if (path) {
      try {
        input = await sharp(await storage().get("assets", path)).rotate().resize(w, h, { fit: "cover" }).png().toBuffer();
      } catch {
        input = null;
      }
    }
    if (!input) {
      // Saved web images, hotlinked stock and unfinished generations never leave the workspace: a neutral tile holds their place.
      if (i.asset_id) placeholders++;
      input = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" rx="${6 * f.scale}" fill="#26262c"/></svg>`);
    }
    layers.push({ left, top, input });
  }
  const buffer = await sharp({ create: { width: f.width, height: f.height, channels: 3, background: "#0e0e11" } }).composite(layers).png({ compressionLevel: 8 }).toBuffer();
  return { buffer, filename: `${safeName(board.name)}.png`, placeholders };
}

export const EXPORT_ZIP_MAX = 150;
export async function exportBoardZip(userId: string, boardId: string): Promise<{ buffer: Buffer; filename: string; included: number; left_out: number }> {
  const { board, items } = await exportItems(userId, boardId);
  const seen = new Set<string>();
  const images = items.filter((i) => i.kind === "image" && i.asset_id && !seen.has(i.asset_id) && seen.add(i.asset_id));
  const ok = images.filter(shareable).slice(0, EXPORT_ZIP_MAX);
  if (!ok.length) throw new HttpError(422, "nothing_to_export", images.length ? "None of this board's images can be exported: saved web images and hotlinked stock stay inside the workspace." : "There are no images on this board yet.");
  const zip = new JSZip();
  const credits = [`${board.name}`, `Exported from Atelier. ${ok.length} image${ok.length === 1 ? "" : "s"} included; ${images.length - ok.length} left out (saved web images, hotlinked stock, or over the ${EXPORT_ZIP_MAX}-image limit).`, ""];
  let n = 0;
  for (const i of ok) {
    try {
      const data = await storage().get("assets", i.storage_path!);
      const ext = (i.storage_path!.split(".").pop() ?? "jpg").toLowerCase();
      const file = `${String(++n).padStart(3, "0")}.${ext}`;
      zip.file(file, data);
      credits.push(`${file}  licence: ${i.license}${i.attribution_text ? `  credit: ${i.attribution_text}` : ""}${i.source_page_url ? `  source: ${i.source_page_url}` : ""}`);
    } catch {
      // a missing file is skipped and counted as left out
    }
  }
  if (!n) throw new HttpError(422, "nothing_to_export", "The image files could not be read. Try again.");
  zip.file("CREDITS.txt", credits.join("\n"));
  return { buffer: await zip.generateAsync({ type: "nodebuffer", compression: "STORE" }), filename: `${safeName(board.name)}.zip`, included: n, left_out: images.length - n };
}
