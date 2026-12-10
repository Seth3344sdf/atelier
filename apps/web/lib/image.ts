import "server-only";
import sharp from "sharp";
import {
  ALLOWED_IMAGE_MIME,
  colorFamily,
  hexToRgb,
  rgbToHex,
  rgbToLab,
  labToRgb,
  deltaE,
  type LAB,
  type PaletteEntry,
  type Box,
} from "@atelier/shared";

sharp.cache(false);

export interface ProbedImage {
  mime: (typeof ALLOWED_IMAGE_MIME)[number];
  width: number;
  height: number;
}

const FORMAT_TO_MIME: Record<string, ProbedImage["mime"]> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heif: "image/avif",
  avif: "image/avif",
};

/**
 * Sniff real content (never trust the declared MIME). Rejects non-images,
 * SVG (script risk) and decompression bombs.
 */
export async function probeImage(buf: Buffer): Promise<ProbedImage> {
  let meta: sharp.Metadata;
  try {
    meta = await sharp(buf, { limitInputPixels: 100_000_000 }).metadata();
  } catch {
    throw new Error("unsupported_image");
  }
  const mime = meta.format ? FORMAT_TO_MIME[meta.format] : undefined;
  if (!mime || !meta.width || !meta.height) throw new Error("unsupported_image");
  const rotated = (meta.orientation ?? 1) >= 5;
  return { mime, width: rotated ? meta.height : meta.width, height: rotated ? meta.width : meta.height };
}

/** Normalised, EXIF-rotated, metadata-stripped copy. GIF/AVIF are converted to PNG/JPEG. */
export async function normalizeImage(buf: Buffer, probed: ProbedImage): Promise<{ data: Buffer; mime: string; width: number; height: number }> {
  const img = sharp(buf, { limitInputPixels: 100_000_000, animated: false }).rotate();
  let out: Buffer;
  let mime: string;
  if (probed.mime === "image/png" || probed.mime === "image/gif") {
    out = await img.png({ compressionLevel: 8 }).toBuffer();
    mime = "image/png";
  } else if (probed.mime === "image/webp") {
    out = await img.webp({ quality: 92 }).toBuffer();
    mime = "image/webp";
  } else {
    out = await img.jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    mime = "image/jpeg";
  }
  const meta = await sharp(out).metadata();
  return { data: out, mime, width: meta.width ?? probed.width, height: meta.height ?? probed.height };
}

export async function makeThumbnail(buf: Buffer, width = 480): Promise<Buffer> {
  return sharp(buf).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
}

export function extensionFor(mime: string): string {
  return mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : "jpg";
}

// ---------------------------------------------------------------------------
// Palette extraction: k-means in Lab space over a downsampled image, seeded by
// node-vibrant's swatches when available. Returns 6 swatches with proportions.
// ---------------------------------------------------------------------------
export async function extractPalette(buf: Buffer, k = 6): Promise<PaletteEntry[]> {
  // Keep alpha so transparent pixels (logos, cut-outs) don't count as black.
  const { data, info } = await sharp(buf).rotate().resize(64, 64, { fit: "inside" }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixels: LAB[] = [];
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i + 3]! < 128) continue;
    pixels.push(rgbToLab([data[i]!, data[i + 1]!, data[i + 2]!]));
  }
  let seeds: LAB[] = [];
  try {
    const { Vibrant } = await import("node-vibrant/node");
    const palette = await Vibrant.from(buf).quality(3).getPalette();
    seeds = Object.values(palette)
      .filter((s): s is NonNullable<typeof s> => Boolean(s))
      .map((s) => rgbToLab(s.rgb as [number, number, number]));
  } catch {
    // vibrant is a seeding optimisation only
  }
  const clusters = kmeansLab(pixels, k, seeds);
  return clusters
    .filter((c) => c.count > 0)
    .map((c) => ({ hex: rgbToHex(labToRgb(c.center)), proportion: c.count / pixels.length }))
    .sort((a, b) => b.proportion - a.proportion)
    .slice(0, k)
    .map((s) => ({ ...s, proportion: Math.round(s.proportion * 1000) / 1000 }));
}

export function kmeansLab(points: LAB[], k: number, seeds: LAB[] = [], iterations = 12): { center: LAB; count: number }[] {
  if (points.length === 0) return [];
  const centers: LAB[] = [];
  for (const s of seeds) {
    if (centers.length >= k) break;
    if (centers.every((c) => deltaE(c, s) > 8)) centers.push(s);
  }
  // k-means++ style farthest-point fill for the remaining centres (deterministic).
  if (centers.length === 0) centers.push(points[Math.floor(points.length / 2)]!);
  while (centers.length < k) {
    let best = points[0]!;
    let bestD = -1;
    for (const p of points) {
      const d = Math.min(...centers.map((c) => deltaE(c, p)));
      if (d > bestD) {
        bestD = d;
        best = p;
      }
    }
    if (bestD < 1) break;
    centers.push(best);
  }
  let assign = new Array<number>(points.length).fill(0);
  for (let it = 0; it < iterations; it++) {
    assign = points.map((p) => {
      let bi = 0;
      let bd = Infinity;
      centers.forEach((c, i) => {
        const d = deltaE(c, p);
        if (d < bd) {
          bd = d;
          bi = i;
        }
      });
      return bi;
    });
    const sums = centers.map(() => [0, 0, 0, 0]);
    points.forEach((p, i) => {
      const s = sums[assign[i]!]!;
      s[0]! += p[0];
      s[1]! += p[1];
      s[2]! += p[2];
      s[3]! += 1;
    });
    sums.forEach((s, i) => {
      if (s[3]! > 0) centers[i] = [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!];
    });
  }
  const counts = centers.map(() => 0);
  for (const a of assign) counts[a]!++;
  return centers.map((center, i) => ({ center, count: counts[i]! }));
}

export function colorFamiliesOf(palette: PaletteEntry[]): string[] {
  const set = new Set<string>();
  for (const s of palette) if (s.proportion >= 0.08) set.add(colorFamily(s.hex));
  return [...set];
}

// ---------------------------------------------------------------------------
// Image statistics used by local providers and the subject finder.
// ---------------------------------------------------------------------------
export interface ImageStats {
  brightness: number; // 0..1
  saturation: number; // 0..1
  contrast: number; // 0..1
  warmth: number; // -1 (cool) .. 1 (warm)
  edgeDensity: number; // 0..1
  aspect: number;
}

export async function imageStats(buf: Buffer): Promise<ImageStats> {
  const img = sharp(buf).rotate();
  const meta = await img.metadata();
  const { data, info } = await img.clone().resize(96, 96, { fit: "inside" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let sumL = 0;
  let sumL2 = 0;
  let sumS = 0;
  let sumWarm = 0;
  let edges = 0;
  const n = info.width * info.height;
  const lum: number[] = new Array(n);
  for (let i = 0, p = 0; i < data.length; i += info.channels, p++) {
    const r = data[i]! / 255;
    const g = data[i + 1]! / 255;
    const b = data[i + 2]! / 255;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    lum[p] = l;
    sumL += l;
    sumL2 += l * l;
    sumS += mx === 0 ? 0 : (mx - mn) / mx;
    sumWarm += r - b;
  }
  for (let y = 1; y < info.height; y++) {
    for (let x = 1; x < info.width; x++) {
      const i = y * info.width + x;
      const g = Math.abs(lum[i]! - lum[i - 1]!) + Math.abs(lum[i]! - lum[i - info.width]!);
      if (g > 0.12) edges++;
    }
  }
  const mean = sumL / n;
  const sd = Math.sqrt(Math.max(0, sumL2 / n - mean * mean));
  return {
    brightness: mean,
    saturation: sumS / n,
    contrast: Math.min(1, sd / 0.35),
    warmth: Math.max(-1, Math.min(1, (sumWarm / n) * 3)),
    edgeDensity: edges / n,
    aspect: (meta.width ?? 1) / (meta.height ?? 1),
  };
}

/**
 * Saliency-style subject box: cells whose colour differs most from the image's
 * border colour (a proxy for background) form the subject. Normalised 0..1.
 */
export async function findSubjectBox(buf: Buffer): Promise<Box | null> {
  const G = 24;
  const { data, info } = await sharp(buf).rotate().resize(G, G, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const lab: LAB[] = [];
  for (let i = 0; i < data.length; i += info.channels) lab.push(rgbToLab([data[i]!, data[i + 1]!, data[i + 2]!]));
  const border: LAB[] = [];
  for (let y = 0; y < G; y++)
    for (let x = 0; x < G; x++) if (x === 0 || y === 0 || x === G - 1 || y === G - 1) border.push(lab[y * G + x]!);
  const bg: LAB = [0, 1, 2].map((k) => border.reduce((s, c) => s + c[k]!, 0) / border.length) as LAB;
  const dist = lab.map((c) => deltaE(c, bg));
  const sorted = [...dist].sort((a, b) => a - b);
  const threshold = Math.max(12, sorted[Math.floor(sorted.length * 0.6)]!);
  let minX = G, minY = G, maxX = -1, maxY = -1, count = 0;
  for (let y = 0; y < G; y++) {
    for (let x = 0; x < G; x++) {
      if (dist[y * G + x]! >= threshold) {
        count++;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  }
  if (count < 4 || maxX < 0) return null;
  const box = { x: minX / G, y: minY / G, width: (maxX - minX + 1) / G, height: (maxY - minY + 1) / G };
  // A "subject" covering nearly the whole frame carries no cropping information.
  if (box.width * box.height > 0.9) return null;
  return box;
}

/** Downsample to a 16×16 Lab grid → 768-dim vector (local embedding provider). */
export async function colorLayoutVector(buf: Buffer): Promise<number[]> {
  const { data, info } = await sharp(buf).rotate().resize(16, 16, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const v: number[] = [];
  for (let i = 0; i < data.length; i += info.channels) {
    const [L, a, b] = rgbToLab([data[i]!, data[i + 1]!, data[i + 2]!]);
    v.push(L / 100 - 0.5, a / 128, b / 128);
  }
  return normalize(v);
}

export function normalize(v: number[]): number[] {
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export { hexToRgb };
