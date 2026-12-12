import "server-only";
/** The local defect checks (lib/editor/defects.ts) run on a stored image. */
import sharp from "sharp";
import { detectDefects, type LocalDefect } from "./defects";

export async function localDefects(buffer: Buffer): Promise<LocalDefect[]> {
  try {
    const { data, info } = await sharp(buffer).rotate().resize(160, 160, { fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
    return detectDefects(new Uint8Array(data.buffer, data.byteOffset, data.length), info.width, info.height);
  } catch {
    return [];
  }
}
