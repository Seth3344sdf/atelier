import "server-only";
import JSZip from "jszip";
import sharp from "sharp";
import { contrastText, exportFileName, resolveSize, SOCIAL_PRESET_IDS, type ExportRequest, type Box } from "@atelier/shared";
import { serviceDb, asUser } from "./db";
import { badRequest, notFound } from "./http";
import { loadAssetBytes, type AssetRow } from "./assets";
import { encode, fitToSize } from "./fit";
import { storage } from "./storage";
import { enqueue } from "./jobs";
import { imageProvider } from "./providers/image";
import { adjustCredits } from "./credits";
import { recordSignal } from "./taste/signals";
import { atelierTag } from "./performance/match";

export function expandPresets(req: Pick<ExportRequest, "presets" | "all_social">): string[] {
  const list = req.all_social ? [...SOCIAL_PRESET_IDS, ...req.presets] : req.presets;
  return [...new Set(list)];
}

export async function startExport(userId: string, req: ExportRequest): Promise<{ exportId: string }> {
  const sql = serviceDb();
  const presets = expandPresets(req);
  for (const p of presets) resolveSize(p); // validates
  const owned = await sql<{ id: string }[]>`select id from assets where id = any(${req.asset_ids}) and workspace_id = ${req.workspace_id} and status = 'active'`;
  if (owned.length !== new Set(req.asset_ids).size) throw badRequest("Some images are not in this workspace");
  if (req.campaign_id) {
    const [c] = await sql`select id from campaigns where id = ${req.campaign_id} and workspace_id = ${req.workspace_id}`;
    if (!c) throw notFound("Campaign not found");
  }
  const [row] = await sql<{ id: string }[]>`
    insert into exports (workspace_id, campaign_id, created_by, asset_ids, presets, format, options)
    values (${req.workspace_id}, ${req.campaign_id ?? null}, ${userId}, ${req.asset_ids}, ${presets}, ${req.format},
      ${sql.json({ file_format: req.file_format, fit: req.fit, overlay: req.overlay ?? null, campaign_name: req.campaign_name } as never)})
    returning id`;
  // Exporting an image is a passive taste signal. It must never block the export itself.
  for (const id of new Set(req.asset_ids)) {
    await recordSignal({ workspaceId: req.workspace_id, kind: "export", assetId: id, userId, source: "export" })
      .catch((e: unknown) => console.warn("[taste] export signal failed:", e instanceof Error ? e.message : e));
  }
  await enqueue("runExport", { exportId: row!.id }, req.workspace_id);
  return { exportId: row!.id };
}

interface ExportRow {
  id: string;
  workspace_id: string;
  asset_ids: string[];
  presets: string[];
  format: "png" | "jpg" | "webp" | "zip";
  options: {
    file_format: "png" | "jpg" | "webp";
    fit: "smart" | "crop" | "expand";
    overlay: { logo: boolean; logo_position: string; text?: string; text_position: string } | null;
    campaign_name: string;
  };
}

export interface ExportedFile {
  name: string;
  asset_id: string;
  preset: string;
  width: number;
  height: number;
  mode: string;
  subject_visible: boolean;
}

async function applyOverlay(
  buf: Buffer,
  w: number,
  h: number,
  overlay: NonNullable<ExportRow["options"]["overlay"]>,
  brand: { logo: Buffer | null; primary: string; font: string },
): Promise<Buffer> {
  const layers: sharp.OverlayOptions[] = [];
  const pad = Math.round(Math.min(w, h) * 0.05);
  if (overlay.logo && brand.logo) {
    const lw = Math.max(24, Math.round(Math.min(w, h) * 0.16));
    const logo = await sharp(brand.logo).resize({ width: lw, height: lw, fit: "inside" }).png().toBuffer();
    const lm = await sharp(logo).metadata();
    const [vert, horiz] = overlay.logo_position.split("-") as ["top" | "bottom", "left" | "right"];
    layers.push({
      input: logo,
      left: horiz === "left" ? pad : w - (lm.width ?? lw) - pad,
      top: vert === "top" ? pad : h - (lm.height ?? lw) - pad,
    });
  }
  if (overlay.text) {
    const size = Math.max(10, Math.round(Math.min(w, h) * (h < 150 ? 0.28 : 0.06)));
    const barH = Math.round(size * 2.2);
    const y = overlay.text_position === "top" ? 0 : overlay.text_position === "center" ? Math.round((h - barH) / 2) : h - barH;
    const fg = contrastText(brand.primary);
    const esc = overlay.text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
    layers.push({
      input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
        <rect x="0" y="${y}" width="${w}" height="${barH}" fill="${brand.primary}" opacity="0.88"/>
        <text x="${w / 2}" y="${y + barH / 2 + size * 0.35}" text-anchor="middle" font-family="${brand.font}, Helvetica, Arial, sans-serif"
          font-size="${size}" font-weight="700" fill="${fg}">${esc}</text></svg>`),
      left: 0,
      top: 0,
    });
  }
  return layers.length ? sharp(buf).composite(layers).png().toBuffer() : buf;
}

/** runExport job. */
export async function runExport(exportId: string): Promise<void> {
  const sql = serviceDb();
  const [ex] = await sql<ExportRow[]>`select id, workspace_id, asset_ids, presets, format, options from exports where id = ${exportId}`;
  if (!ex) throw new Error("export not found");
  await sql`update exports set status = 'running' where id = ${exportId}`;
  try {
    const [kit] = await sql<{ brand_name: string | null; logo_asset_id: string | null; colors: { hex: string; role?: string }[]; fonts: { family: string }[] }[]>`
      select brand_name, logo_asset_id, colors, fonts from brand_kits where workspace_id = ${ex.workspace_id}`;
    const assets = await sql<(Pick<AssetRow, "id" | "storage_path" | "hotlink_url" | "mime" | "analysis">)[]>`
      select id, storage_path, hotlink_url, mime, analysis from assets where id = any(${ex.asset_ids}) and status = 'active'`;
    let logo: Buffer | null = null;
    if (ex.options.overlay?.logo && kit?.logo_asset_id) {
      const [l] = await sql<Pick<AssetRow, "storage_path" | "hotlink_url" | "mime">[]>`select storage_path, hotlink_url, mime from assets where id = ${kit.logo_asset_id}`;
      if (l) logo = (await loadAssetBytes(l)).buffer;
    }
    const primary = kit?.colors.find((c) => c.role === "primary")?.hex ?? kit?.colors[0]?.hex ?? "#111111";
    const font = kit?.fonts[0]?.family ?? "Helvetica";
    const brand = kit?.brand_name || "brand";
    const fileFormat = ex.format === "zip" ? ex.options.file_format : ex.format;
    const useAiExpand = imageProvider().name !== "local";

    const zip = new JSZip();
    const files: ExportedFile[] = [];
    const single: { name: string; data: Buffer }[] = [];
    for (const a of assets) {
      const { buffer } = await loadAssetBytes(a);
      const subject = ((a.analysis as { subject_bbox?: Box | null } | null)?.subject_bbox) ?? null;
      for (const presetId of ex.presets) {
        const size = resolveSize(presetId);
        const fit = await fitToSize(buffer, size.width, size.height, {
          mode: ex.options.fit,
          subject,
          expandFn: useAiExpand
            ? async (b, w, h) => {
                // AI outpainting costs 1 credit; fall back to blur-fill when the workspace has none left.
                try {
                  await adjustCredits(ex.workspace_id, -1, "export:expand");
                } catch {
                  const { blurFillExpand } = await import("./providers/image");
                  return blurFillExpand(b, w, h);
                }
                return imageProvider().expand({ prompt: "seamlessly extend the background", source: { buffer: b, mime: "image/png" }, width: w, height: h }, ex.workspace_id);
              }
            : undefined,
        });
        let out = fit.buffer;
        if (ex.options.overlay) out = await applyOverlay(out, size.width, size.height, ex.options.overlay, { logo, primary, font });
        const data = await encode(out, fileFormat);
        // brand_campaign_atl-<id>_preset_WxH: the tag lets a later ad results import link back to this image.
        const name = exportFileName(brand, ex.options.campaign_name, `${atelierTag(a.id)}_${size.id}`, size.width, size.height, fileFormat);
        zip.file(name, data);
        single.push({ name, data });
        files.push({ name, asset_id: a.id, preset: size.id, width: size.width, height: size.height, mode: fit.mode, subject_visible: fit.subjectVisible });
      }
    }
    let path: string;
    if (ex.format === "zip" || single.length > 1) {
      const data = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
      path = `${ex.workspace_id}/${ex.id}/${exportFileName(brand, ex.options.campaign_name, "all", 0, 0, "zip").replace("_all_0x0", "")}`;
      await storage().put("exports", path, data, "application/zip");
    } else {
      path = `${ex.workspace_id}/${ex.id}/${single[0]!.name}`;
      await storage().put("exports", path, single[0]!.data, fileFormat === "jpg" ? "image/jpeg" : `image/${fileFormat}`);
    }
    await sql`update exports set status = 'done', storage_path = ${path}, files = ${sql.json(files as never)} where id = ${exportId}`;
    await sql`update campaigns set status = 'done' where id = (select campaign_id from exports where id = ${exportId}) and status = 'exporting'`;
  } catch (err) {
    await sql`update exports set status = 'failed', error = ${err instanceof Error ? err.message.slice(0, 1000) : String(err)} where id = ${exportId}`;
    throw err;
  }
}

export function exportDownloadName(path: string): string {
  return path.split("/").pop() ?? "export";
}

export const EXPORT_URL_TTL = 3600;

export interface ExportView {
  id: string;
  campaign_id: string | null;
  status: "queued" | "running" | "done" | "failed";
  presets: string[];
  format: string;
  asset_ids: string[];
  files: ExportedFile[];
  error: string | null;
  created_at: Date;
  options: { campaign_name?: string; fit?: string; file_format?: string };
  download_url: string | null;
  file_name: string | null;
}

/** Exports visible to the user (RLS), with a short-lived signed download URL when done. */
export async function readExports(userId: string, where: { id?: string; workspaceId?: string; limit?: number }): Promise<ExportView[]> {
  const rows = await asUser(userId, (tx) => tx<(Omit<ExportView, "download_url" | "file_name"> & { storage_path: string | null })[]>`
    select id, campaign_id, status, presets, format, asset_ids, files, error, created_at, options, storage_path from exports
    where true ${where.id ? tx`and id = ${where.id}` : tx``} ${where.workspaceId ? tx`and workspace_id = ${where.workspaceId}` : tx``}
    order by created_at desc limit ${where.limit ?? 50}`);
  return Promise.all(rows.map(async ({ storage_path, ...r }) => ({
    ...r,
    file_name: storage_path ? exportDownloadName(storage_path) : null,
    download_url: storage_path && r.status === "done" ? await storage().signedUrl("exports", storage_path, EXPORT_URL_TTL, exportDownloadName(storage_path)) : null,
  })));
}
