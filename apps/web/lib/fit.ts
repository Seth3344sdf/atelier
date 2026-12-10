import "server-only";
import sharp from "sharp";
import { fitStrategy, smartCropRect, type Box } from "@atelier/shared";
import { blurFillExpand } from "./providers/image";

export interface FitResult {
  buffer: Buffer;
  mode: "crop" | "expand" | "exact";
  subjectVisible: boolean;
}

/**
 * Bring an image to exact pixel dimensions.
 *  - smart: subject-aware crop; switches to expand when the crop would remove
 *    >35% of an axis or cut the subject bounding box.
 *  - crop / expand: force the strategy.
 * `expandFn` lets callers use AI outpainting; default is blur-fill.
 */
export async function fitToSize(
  src: Buffer,
  width: number,
  height: number,
  opts: { mode?: "smart" | "crop" | "expand"; subject?: Box | null; expandFn?: (buf: Buffer, w: number, h: number) => Promise<Buffer> } = {},
): Promise<FitResult> {
  const img = sharp(src).rotate();
  const meta = await img.metadata();
  const sw = meta.width ?? width;
  const sh = meta.height ?? height;
  if (sw * height === sh * width) {
    return { buffer: await img.resize(width, height).png().toBuffer(), mode: "exact", subjectVisible: true };
  }
  const mode = opts.mode ?? "smart";
  const rect = smartCropRect(sw, sh, width, height, opts.subject ?? null);
  const strategy = fitStrategy(sw, sh, width, height);
  const useExpand = mode === "expand" || (mode === "smart" && (strategy.mode === "expand" || !rect.subjectFullyVisible));
  if (useExpand) {
    const oriented = await img.clone().png().toBuffer();
    const expanded = opts.expandFn ? await opts.expandFn(oriented, width, height) : await blurFillExpand(oriented, width, height);
    const out = await sharp(expanded).resize(width, height, { fit: "cover" }).png().toBuffer();
    return { buffer: out, mode: "expand", subjectVisible: true };
  }
  const out = await img
    .clone()
    .extract({ left: rect.x, top: rect.y, width: Math.max(1, Math.min(rect.width, sw - rect.x)), height: Math.max(1, Math.min(rect.height, sh - rect.y)) })
    .resize(width, height, { fit: "fill" })
    .png()
    .toBuffer();
  return { buffer: out, mode: "crop", subjectVisible: rect.subjectFullyVisible };
}

export async function encode(buf: Buffer, format: "png" | "jpg" | "webp"): Promise<Buffer> {
  const s = sharp(buf);
  if (format === "jpg") return s.flatten({ background: "#ffffff" }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  if (format === "webp") return s.webp({ quality: 90 }).toBuffer();
  return s.png({ compressionLevel: 8 }).toBuffer();
}
