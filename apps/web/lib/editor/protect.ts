import "server-only";
/**
 * Protected layers (D16, F4, F5): the product, cut out of the original image, and the logo, from
 * its original file, are composited back over every edit of that image, so those pixels never change.
 *
 *   createLayer(userId, input)             build and store a layer for an image family
 *   removeLayer(userId, ws, layerId)
 *   applyProtection(buffer, ws, rootId)    composite the family's layers over an edit and verify the stored bytes
 *   verifyAsset(ws, assetId)               re-check an existing version (the editor runs this before export)
 *
 * Layers have hard alpha (see protect-pixels.ts): "protected" means byte-identical. They apply to
 * edits that keep the image's pixel size; an expand or an upscale changes the size, so those
 * versions are marked as not protected rather than pretending.
 */
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { asUser, serviceDb } from "../db";
import { loadAssetBytes, type AssetRow } from "../assets";
import { storage } from "../storage";
import { badRequest, notFound } from "../http";
import { imageProvider } from "../providers/image";
import { compositeProtected, hardenAlpha, verifyProtected, type ProtectionCheck } from "./protect-pixels";
import { boxSchema, type Box } from "./ops";
import { ensureVersion, type VersionRow } from "./versions";

interface LayerRow { id: string; kind: "product" | "logo"; layer_path: string; width: number; height: number; opaque_pixels: number }

async function assetBytes(workspaceId: string, assetId: string): Promise<{ buffer: Buffer; mime: string; width: number; height: number }> {
  const [a] = await serviceDb()<Pick<AssetRow, "id" | "storage_path" | "hotlink_url" | "mime" | "width" | "height">[]>`
    select id, storage_path, hotlink_url, mime, width, height from assets where id = ${assetId} and workspace_id = ${workspaceId} and status = 'active'`;
  if (!a) throw notFound("Image not found");
  const { buffer, mime } = await loadAssetBytes(a);
  const meta = await sharp(buffer).rotate().metadata();
  return { buffer, mime, width: meta.width ?? a.width ?? 0, height: meta.height ?? a.height ?? 0 };
}

const raw = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.length);

/** Product layer: the subject of `image`, optionally limited to a box, with hard alpha. Exported for tests. */
export async function productLayer(image: Buffer, width: number, height: number, cut: Buffer, box?: Box | null): Promise<{ png: Buffer; opaque: number }> {
  // Colour comes from the image itself, alpha from the cut-out: the cut-out model may have re-encoded the colours.
  const rgb = await sharp(image).rotate().resize(width, height, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const alpha = await sharp(cut).resize(width, height, { fit: "fill" }).ensureAlpha().extractChannel(3).raw().toBuffer();
  const rgba = new Uint8Array(width * height * 4);
  const bx0 = box ? Math.floor(box.x * width) : 0, by0 = box ? Math.floor(box.y * height) : 0;
  const bx1 = box ? Math.ceil((box.x + box.w) * width) : width, by1 = box ? Math.ceil((box.y + box.h) * height) : height;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      rgba[p * 4] = rgb[p * 3]!;
      rgba[p * 4 + 1] = rgb[p * 3 + 1]!;
      rgba[p * 4 + 2] = rgb[p * 3 + 2]!;
      rgba[p * 4 + 3] = x >= bx0 && x < bx1 && y >= by0 && y < by1 ? alpha[p]! : 0;
    }
  }
  const opaque = hardenAlpha(rgba);
  return { png: await sharp(Buffer.from(rgba.buffer), { raw: { width, height, channels: 4 } }).png().toBuffer(), opaque };
}

/** Logo layer: the logo file, fitted inside the box, on a transparent canvas of the image's size. Exported for tests. */
export async function logoLayer(logo: Buffer, width: number, height: number, box: Box): Promise<{ png: Buffer; opaque: number }> {
  const bw = Math.max(8, Math.round(box.w * width)), bh = Math.max(8, Math.round(box.h * height));
  const fitted = await sharp(logo).rotate().resize(bw, bh, { fit: "inside" }).ensureAlpha().png().toBuffer();
  const fm = await sharp(fitted).metadata();
  const left = Math.min(width - (fm.width ?? bw), Math.max(0, Math.round(box.x * width + (bw - (fm.width ?? bw)) / 2)));
  const top = Math.min(height - (fm.height ?? bh), Math.max(0, Math.round(box.y * height + (bh - (fm.height ?? bh)) / 2)));
  const canvas = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: fitted, left, top }]).raw().toBuffer();
  const rgba = raw(canvas).slice();
  const opaque = hardenAlpha(rgba);
  return { png: await sharp(Buffer.from(rgba.buffer), { raw: { width, height, channels: 4 } }).png().toBuffer(), opaque };
}

export const DEFAULT_LOGO_BOX: Box = { x: 0.76, y: 0.84, w: 0.18, h: 0.1 };

export async function createLayer(userId: string, input: { workspaceId: string; assetId: string; kind: "product" | "logo"; box?: Box | null; logoAssetId?: string | null }): Promise<{ id: string; kind: string; opaque_pixels: number; root_asset_id: string }> {
  const version = await ensureVersion(input.workspaceId, input.assetId, userId);
  const root = await assetBytes(input.workspaceId, version.root_asset_id);
  if (!root.width || !root.height) throw badRequest("This image has no readable size");
  const box = input.box ? boxSchema.parse(input.box) : null;
  let layer: { png: Buffer; opaque: number };
  let sourceId: string | null = version.root_asset_id;
  if (input.kind === "product") {
    const cut = await imageProvider().removeBackground({ buffer: root.buffer, mime: root.mime }, input.workspaceId);
    layer = await productLayer(root.buffer, root.width, root.height, cut, box);
    if (layer.opaque < root.width * root.height * 0.005) throw badRequest("No clear product was found to protect. Draw a box around it and try again.");
    if (layer.opaque > root.width * root.height * 0.97) throw badRequest("The cut-out covers the whole image, so there would be nothing left to edit. Draw a box around the product instead.");
  } else {
    const sql = serviceDb();
    const [kit] = await sql<{ logo_asset_id: string | null }[]>`select logo_asset_id from brand_kits where workspace_id = ${input.workspaceId}`;
    sourceId = input.logoAssetId ?? kit?.logo_asset_id ?? null;
    if (!sourceId) throw badRequest("Add your logo in the Brand kit first: the protected logo is always the original file.");
    const logo = await assetBytes(input.workspaceId, sourceId);
    layer = await logoLayer(logo.buffer, root.width, root.height, box ?? DEFAULT_LOGO_BOX);
    if (layer.opaque === 0) throw badRequest("The logo file has no opaque pixels to place");
  }
  const id = randomUUID();
  const path = `${input.workspaceId}/protect/${id}.png`;
  await storage().put("assets", path, layer.png, "image/png");
  const rows = await asUser(userId, (tx) => tx<{ id: string }[]>`
    insert into protected_layers (id, workspace_id, root_asset_id, kind, source_asset_id, box, layer_path, width, height, opaque_pixels, created_by)
    values (${id}, ${input.workspaceId}, ${version.root_asset_id}, ${input.kind}, ${sourceId}, ${tx.json((box ?? (input.kind === "logo" ? DEFAULT_LOGO_BOX : { x: 0, y: 0, w: 1, h: 1 })) as never)},
      ${path}, ${root.width}, ${root.height}, ${layer.opaque}, ${userId})
    on conflict (root_asset_id, kind) do update set box = excluded.box, layer_path = excluded.layer_path, source_asset_id = excluded.source_asset_id,
      width = excluded.width, height = excluded.height, opaque_pixels = excluded.opaque_pixels, created_at = now()
    returning id`);
  return { id: rows[0]!.id, kind: input.kind, opaque_pixels: layer.opaque, root_asset_id: version.root_asset_id };
}

export async function removeLayer(userId: string, workspaceId: string, layerId: string): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`delete from protected_layers where id = ${layerId} and workspace_id = ${workspaceId} returning id`);
  if (rows.length === 0) throw notFound("Layer not found");
}

async function layersOf(workspaceId: string, rootAssetId: string): Promise<(LayerRow & { rgba: Uint8Array })[]> {
  const rows = await serviceDb()<LayerRow[]>`
    select id, kind, layer_path, width, height, opaque_pixels from protected_layers where workspace_id = ${workspaceId} and root_asset_id = ${rootAssetId} order by kind desc`;
  const out: (LayerRow & { rgba: Uint8Array })[] = [];
  for (const r of rows) {
    const png = await storage().get("assets", r.layer_path);
    out.push({ ...r, rgba: raw(await sharp(png).ensureAlpha().raw().toBuffer()) });
  }
  return out;
}

/**
 * Composite the family's protected layers over an edited image, encode it, then decode the encoded
 * file and compare: what is verified is what will be stored. Product first, logo on top.
 */
export async function applyProtection(buffer: Buffer, workspaceId: string, rootAssetId: string, only?: "product" | "logo"): Promise<{ buffer: Buffer; protection: VersionRow["protection"] }> {
  const layers = (await layersOf(workspaceId, rootAssetId)).filter((l) => !only || l.kind === only);
  if (layers.length === 0) return { buffer, protection: null };
  const { data, info } = await sharp(buffer).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const fits = layers.filter((l) => l.width === info.width && l.height === info.height);
  if (fits.length === 0) return { buffer, protection: { layers: [], verified: false, changed: 0, skipped: "This step changed the image size, so the protected layers could not be re-applied to it." } };
  let px = raw(data);
  for (const l of fits) px = compositeProtected(px, 4, l.rgba);
  const png = await sharp(Buffer.from(px.buffer, px.byteOffset, px.length), { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
  const check = await verifyBuffer(png, fits);
  return { buffer: png, protection: { layers: fits.map((l) => ({ kind: l.kind, pixels: l.opaque_pixels })), verified: check.identical, changed: check.changed } };
}

async function verifyBuffer(png: Buffer, layers: { kind: string; rgba: Uint8Array; width: number; height: number }[]): Promise<ProtectionCheck> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const img = raw(data);
  let pixels = 0, changed = 0;
  // The logo sits on top of the product, so product pixels under the logo are expected to differ: skip them.
  const top = layers.find((l) => l.kind === "logo");
  for (const l of layers) {
    if (l.width !== info.width || l.height !== info.height) return { pixels: 0, changed: 0, identical: false };
    const layer = l.kind === "product" && top ? maskOut(l.rgba, top.rgba) : l.rgba;
    const c = verifyProtected(img, 4, layer);
    pixels += c.pixels;
    changed += c.changed;
  }
  return { pixels, changed, identical: pixels > 0 && changed === 0 };
}

function maskOut(layer: Uint8Array, over: Uint8Array): Uint8Array {
  const out = layer.slice();
  for (let i = 3; i < out.length; i += 4) if (over[i] === 255) out[i] = 0;
  return out;
}

export interface AssetProtectionReport { protected: boolean; verified: boolean; pixels: number; changed: number; layers: string[]; reason?: string }

/** Re-check a stored version against its family's layers. Used before export. */
export async function verifyAsset(workspaceId: string, assetId: string): Promise<AssetProtectionReport> {
  const [v] = await serviceDb()<{ root_asset_id: string }[]>`select root_asset_id from image_versions where workspace_id = ${workspaceId} and asset_id = ${assetId}`;
  if (!v) return { protected: false, verified: false, pixels: 0, changed: 0, layers: [], reason: "This image has no protected layers." };
  const layers = await layersOf(workspaceId, v.root_asset_id);
  if (layers.length === 0) return { protected: false, verified: false, pixels: 0, changed: 0, layers: [], reason: "This image has no protected layers." };
  const img = await assetBytes(workspaceId, assetId);
  // The original is the source of the product layer; a logo layer only exists on versions made after it was added.
  const applicable = assetId === v.root_asset_id ? layers.filter((l) => l.kind === "product") : layers;
  if (applicable.length === 0) return { protected: true, verified: false, pixels: 0, changed: 0, layers: [], reason: "The logo is added to edits of this image, not to the original." };
  const check = await verifyBuffer(await sharp(img.buffer).rotate().png().toBuffer(), applicable);
  return {
    protected: true, verified: check.identical, pixels: check.pixels, changed: check.changed, layers: applicable.map((l) => l.kind),
    reason: check.identical ? undefined : check.pixels === 0 ? "This version is a different size from the protected layers." : `${check.changed} protected pixels differ from the original.`,
  };
}

/**
 * Make a version of an image with its protected layers composited on (used right after the logo is
 * added, so it is visible at once). Free: nothing is generated.
 */
export async function stampVersion(userId: string, workspaceId: string, assetId: string, label: string, only: "product" | "logo" = "logo"): Promise<{ asset_id: string; protection: VersionRow["protection"] }> {
  const { ingestImage } = await import("../assets");
  const { addVersion, addMessage } = await import("./versions");
  const version = await ensureVersion(workspaceId, assetId, userId);
  const img = await assetBytes(workspaceId, assetId);
  // Only the new layer is stamped: a version made before the product was locked is not rewritten behind the person's back.
  const guarded = await applyProtection(img.buffer, workspaceId, version.root_asset_id, only);
  if (!guarded.protection?.verified) throw badRequest(guarded.protection?.skipped ?? "The layer could not be placed on this version.");
  const { id } = await ingestImage({ workspaceId, userId, asService: true, buffer: guarded.buffer, origin: "edited", license: "generated" });
  const v = await addVersion({ workspaceId, rootAssetId: version.root_asset_id, assetId: id, parentAssetId: assetId, ops: [], label, protection: guarded.protection, userId });
  await addMessage({ workspaceId, rootAssetId: version.root_asset_id, role: "assistant", body: `${label}. It is locked: every later edit puts it back exactly.`, source: "tool", versionId: v.id, userId });
  return { asset_id: id, protection: guarded.protection };
}
