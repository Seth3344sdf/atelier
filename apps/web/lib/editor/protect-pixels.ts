/**
 * Protected layers, the pixel part. Pure (tests/unit/editor-protect.test.ts).
 *
 * A protected layer is an RGBA raster at the image's own pixel size: the product cut out of the
 * original, or the logo file placed where it belongs. Its alpha is hard (0 or 255), so "protected"
 * has an exact meaning: wherever the layer is opaque, the output pixel must equal the layer pixel.
 *
 *   hardenAlpha(rgba)                 make alpha 0 or 255 (threshold 128); returns the opaque count
 *   compositeProtected(base, layer)   copy the layer's opaque pixels over the base
 *   verifyProtected(image, layer)     count opaque layer pixels whose colour differs in the image
 */

export function hardenAlpha(rgba: Uint8Array, threshold = 128): number {
  let opaque = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i]! >= threshold) {
      rgba[i] = 255;
      opaque++;
    } else rgba[i] = 0;
  }
  return opaque;
}

/** `base` has `baseChannels` (3 or 4) per pixel; `layer` is RGBA of the same width and height. Returns a new buffer. */
export function compositeProtected<T extends Uint8Array>(base: T, baseChannels: 3 | 4, layer: Uint8Array): T {
  const pixels = layer.length / 4;
  if (base.length / baseChannels !== pixels) throw new Error("The protected layer and the image are not the same size");
  const out = base.slice() as T;
  for (let p = 0; p < pixels; p++) {
    if (layer[p * 4 + 3] !== 255) continue;
    const o = p * baseChannels;
    out[o] = layer[p * 4]!;
    out[o + 1] = layer[p * 4 + 1]!;
    out[o + 2] = layer[p * 4 + 2]!;
    if (baseChannels === 4) out[o + 3] = 255;
  }
  return out;
}

export interface ProtectionCheck {
  /** Opaque layer pixels compared. */
  pixels: number;
  /** How many of them differ in the image. */
  changed: number;
  identical: boolean;
}

export function verifyProtected(image: Uint8Array, imageChannels: 3 | 4, layer: Uint8Array): ProtectionCheck {
  const pixels = layer.length / 4;
  if (image.length / imageChannels !== pixels) return { pixels: 0, changed: 0, identical: false };
  let checked = 0, changed = 0;
  for (let p = 0; p < pixels; p++) {
    if (layer[p * 4 + 3] !== 255) continue;
    checked++;
    const o = p * imageChannels;
    if (image[o] !== layer[p * 4] || image[o + 1] !== layer[p * 4 + 1] || image[o + 2] !== layer[p * 4 + 2] || (imageChannels === 4 && image[o + 3] !== 255)) changed++;
  }
  return { pixels: checked, changed, identical: checked > 0 && changed === 0 };
}
