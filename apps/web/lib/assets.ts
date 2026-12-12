import "server-only";
import { randomUUID } from "node:crypto";
import { MAX_IMAGE_BYTES, type AssetOrigin, type License } from "@atelier/shared";
import { asUser, serviceDb, type TxSql } from "./db";
import { assertAssetQuota, PlanLimitError } from "./plan-limits";
import { sha256Hex } from "./crypto";
import { extensionFor, makeThumbnail, normalizeImage, probeImage } from "./image";
import { storage } from "./storage";
import { enqueue } from "./jobs";

export interface IngestInput {
  workspaceId: string;
  /** User performing the action; RLS is enforced unless `asService` is set (jobs/admin). */
  userId: string | null;
  asService?: boolean;
  buffer: Buffer;
  origin: AssetOrigin;
  license: License;
  sourceUrl?: string | null;
  sourcePageUrl?: string | null;
  sourceTitle?: string | null;
  hotlinkUrl?: string | null;
  attributionText?: string | null;
  caption?: string | null;
  tags?: string[];
  isBrandOwned?: boolean;
  isPastWork?: boolean;
  isProductPhoto?: boolean;
  isLogo?: boolean;
  allowAiTraining?: boolean;
  generationId?: string | null;
  boardId?: string | null;
  skipJobs?: boolean;
  /** Extra context for the analyzer (alt text, filename). */
  context?: { alt?: string; filename?: string };
}

export interface IngestResult {
  id: string;
  duplicate: boolean;
}

export class IngestError extends Error {
  constructor(message: string, public code: "invalid" | "plan_limit" = "invalid") {
    super(message);
  }
}

/**
 * The single entry point for bytes becoming an asset: validates (MIME sniff,
 * 20MB cap), dedupes by sha256 per workspace, stores original + thumbnail in
 * the private bucket, inserts the row, and enqueues embed/analyze jobs.
 */
export async function ingestImage(input: IngestInput): Promise<IngestResult> {
  if (input.buffer.byteLength === 0) throw new IngestError("empty file");
  if (input.buffer.byteLength > MAX_IMAGE_BYTES) throw new IngestError("file exceeds 20MB");
  if (input.allowAiTraining && !["owned", "generated"].includes(input.license)) {
    throw new IngestError("AI training is only allowed on brand-owned images");
  }
  let probed;
  try {
    probed = await probeImage(input.buffer);
  } catch {
    throw new IngestError("unsupported or corrupt image (allowed: JPEG, PNG, WebP, GIF, AVIF)");
  }
  const sha = sha256Hex(input.buffer);
  const run = <T>(fn: (tx: TxSql) => Promise<T>): Promise<T> =>
    input.asService || !input.userId ? serviceDb().begin(fn) as Promise<T> : asUser(input.userId, fn);

  const existing = await run((tx) => tx<{ id: string; status: string }[]>`
    select id, status from assets where workspace_id = ${input.workspaceId} and sha256 = ${sha}`);
  if (existing[0]) {
    if (existing[0].status === "removed") throw new IngestError("this image was removed following a copyright notice");
    if (input.boardId) await placeOnBoard(input.workspaceId, input.boardId, [existing[0].id], input.userId, input.asService);
    return { id: existing[0].id, duplicate: true };
  }

  if (input.origin !== "generated") {
    try {
      await assertAssetQuota(input.workspaceId);
    } catch (e) {
      if (e instanceof PlanLimitError) throw new IngestError(e.message, "plan_limit");
      throw e;
    }
  }

  const id = randomUUID();
  const normalized = await normalizeImage(input.buffer, probed);
  const ext = extensionFor(normalized.mime);
  const storagePath = `${input.workspaceId}/${id}.${ext}`;
  const thumbPath = `${input.workspaceId}/${id}_thumb.webp`;
  const thumb = await makeThumbnail(normalized.data);
  await storage().put("assets", storagePath, normalized.data, normalized.mime);
  await storage().put("assets", thumbPath, thumb, "image/webp");

  try {
    await run((tx) => tx`
      insert into assets (id, workspace_id, created_by, origin, storage_path, thumb_path, hotlink_url, source_url, source_page_url,
        source_title, width, height, mime, bytes, sha256, license, attribution_text, allow_ai_training, is_brand_owned,
        is_past_work, is_product_photo, is_logo, caption, tags, generation_id, processing)
      values (${id}, ${input.workspaceId}, ${input.userId}, ${input.origin}, ${storagePath}, ${thumbPath}, ${input.hotlinkUrl ?? null},
        ${input.sourceUrl ?? null}, ${input.sourcePageUrl ?? null}, ${input.sourceTitle?.slice(0, 500) ?? null},
        ${normalized.width}, ${normalized.height}, ${normalized.mime}, ${normalized.data.byteLength}, ${sha}, ${input.license},
        ${input.attributionText ?? null}, ${input.allowAiTraining ?? false}, ${input.isBrandOwned ?? false},
        ${input.isPastWork ?? false}, ${input.isProductPhoto ?? false}, ${input.isLogo ?? false}, ${input.caption ?? null},
        ${input.tags ?? []}, ${input.generationId ?? null},
        ${tx.json({ embed: "queued", analyze: "queued", context: input.context ?? {} } as never)})`);
  } catch (err) {
    await storage().remove("assets", [storagePath, thumbPath]).catch(() => {});
    // Concurrent upload of the same bytes: return the winner.
    if (err instanceof Error && /assets_ws_sha_uniq/.test(err.message)) {
      const [row] = await serviceDb()<{ id: string }[]>`select id from assets where workspace_id = ${input.workspaceId} and sha256 = ${sha}`;
      if (row) return { id: row.id, duplicate: true };
    }
    throw err;
  }

  if (input.boardId) await placeOnBoard(input.workspaceId, input.boardId, [id], input.userId, input.asService);
  if (!input.skipJobs) {
    await enqueue("embedAsset", { assetId: id }, input.workspaceId);
    await enqueue("analyzeAsset", { assetId: id }, input.workspaceId);
  }
  return { id, duplicate: false };
}

/**
 * Queue assets for placement on a board. Rows without a shape_id are
 * materialised into tldraw shapes by the board client on next open.
 */
export async function placeOnBoard(workspaceId: string, boardId: string, assetIds: string[], userId: string | null, asService = false) {
  const fn = async (tx: TxSql) => {
    const [b] = await tx<{ id: string }[]>`select id from boards where id = ${boardId} and workspace_id = ${workspaceId}`;
    if (!b) throw new IngestError("board not found");
    for (const assetId of assetIds) {
      await tx`insert into board_items (board_id, asset_id, kind)
        select ${boardId}, ${assetId}, 'image'
        where not exists (select 1 from board_items where board_id = ${boardId} and asset_id = ${assetId})`;
    }
    await tx`update boards set updated_at = now() where id = ${boardId}`;
  };
  if (asService || !userId) await serviceDb().begin(fn);
  else await asUser(userId, fn);
}

export interface AssetRow {
  id: string;
  workspace_id: string;
  origin: AssetOrigin;
  storage_path: string | null;
  thumb_path: string | null;
  hotlink_url: string | null;
  source_url: string | null;
  source_page_url: string | null;
  source_title: string | null;
  width: number | null;
  height: number | null;
  mime: string | null;
  license: License;
  attribution_text: string | null;
  allow_ai_training: boolean;
  is_brand_owned: boolean;
  is_past_work: boolean;
  is_product_photo: boolean;
  is_logo: boolean;
  status: "active" | "removed";
  palette: { hex: string; proportion: number }[] | null;
  tags: string[];
  caption: string | null;
  analysis: Record<string, unknown> | null;
  brand_match: number | null;
  generation_id: string | null;
  processing: Record<string, unknown>;
  created_at: Date;
  /** "video" (MP4, WebM, animated GIF) and "audio" (MP3, WAV) keep a poster as their image and a playable file beside it. */
  media_kind: "image" | "video" | "audio";
  media_path: string | null;
  media_mime: string | null;
  duration_ms: number | null;
}

export const ASSET_COLUMNS = `id, workspace_id, origin, storage_path, thumb_path, hotlink_url, source_url, source_page_url, source_title,
  width, height, mime, license, attribution_text, allow_ai_training, is_brand_owned, is_past_work, is_product_photo, is_logo,
  status, palette, tags, caption, analysis, brand_match, generation_id, processing, created_at, media_kind, media_path, media_mime, duration_ms`;

/** Attach short-lived signed URLs (thumb + full) for display. */
export async function withUrls<T extends Pick<AssetRow, "storage_path" | "thumb_path" | "hotlink_url">>(rows: T[]): Promise<(T & { url: string; thumb_url: string; media_url: string | null })[]> {
  const paths = rows.flatMap((r) => [r.storage_path, r.thumb_path].filter((p): p is string => Boolean(p)));
  const signed = await storage().signedUrls("assets", paths, 3600);
  return rows.map((r) => {
    const url = r.storage_path ? signed.get(r.storage_path) ?? "" : r.hotlink_url ?? "";
    const thumb = r.thumb_path ? signed.get(r.thumb_path) ?? url : url;
    // The playable file of a clip is served to workspace members by /api/assets/:id/media.
    const m = r as { id?: string; media_path?: string | null };
    return { ...r, url, thumb_url: thumb, media_url: m.media_path && m.id ? `/api/assets/${m.id}/media` : null };
  });
}

/** Load the original bytes of an asset (stored or hotlinked). */
export async function loadAssetBytes(a: Pick<AssetRow, "storage_path" | "hotlink_url" | "mime">): Promise<{ buffer: Buffer; mime: string }> {
  if (a.storage_path) return { buffer: await storage().get("assets", a.storage_path), mime: a.mime ?? "image/jpeg" };
  if (a.hotlink_url) {
    const { fetchImage } = await import("./fetch-remote");
    const r = await fetchImage(a.hotlink_url);
    return { buffer: r.buffer, mime: r.contentType || "image/jpeg" };
  }
  throw new Error("asset has no bytes");
}
