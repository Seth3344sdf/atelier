import "server-only";
/** The editor's local steps with sharp: grade, text layers, box masks. No AI call, no credit. */
import sharp from "sharp";
import { gradePixels, type GradeSwatch } from "./grade";
import { boxMaskSvg, textLayersSvg } from "./composite";
import type { Box, EditOp, TextLayer } from "./ops";

export async function applyGrade(buffer: Buffer, palette: GradeSwatch[], strength: number): Promise<Buffer> {
  const { data, info } = await sharp(buffer).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const graded = gradePixels(new Uint8Array(data.buffer, data.byteOffset, data.length), 4, palette, strength);
  return sharp(Buffer.from(graded.buffer, graded.byteOffset, graded.length), { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

export async function renderTextLayers(buffer: Buffer, layers: TextLayer[]): Promise<Buffer> {
  const meta = await sharp(buffer).rotate().metadata();
  const w = meta.width ?? 1024, h = meta.height ?? 1024;
  return sharp(buffer).rotate().composite([{ input: Buffer.from(textLayersSvg(layers, w, h)), left: 0, top: 0 }]).png().toBuffer();
}

export async function boxMask(box: Box, width: number, height: number): Promise<Buffer> {
  return sharp(Buffer.from(boxMaskSvg(box, width, height))).png().toBuffer();
}

/** Apply grade and text steps, in order. */
export async function applyPostOps(buffer: Buffer, ops: Extract<EditOp, { type: "grade" | "text" }>[], palette: GradeSwatch[]): Promise<Buffer> {
  let out = buffer;
  for (const op of ops) {
    if (op.type === "grade") out = await applyGrade(out, palette, op.strength);
    else out = await renderTextLayers(out, op.layers);
  }
  return out;
}

/** Bring a model's output to the exact pixel size of the image it edited (models return their own sizes). */
export async function toSize(buffer: Buffer, width: number, height: number): Promise<Buffer> {
  const meta = await sharp(buffer).metadata();
  if (meta.width === width && meta.height === height) return buffer;
  const sameShape = Math.abs((meta.width ?? 1) / (meta.height ?? 1) - width / height) < 0.03;
  return sharp(buffer).resize(width, height, { fit: sameShape ? "fill" : "cover", position: "attention" }).png().toBuffer();
}
