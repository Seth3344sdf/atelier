/**
 * Renders the plates in public/plates: public-domain images given a material finish.
 *
 *   PLATES_SRC=<dir> pnpm tsx scripts/plates.ts
 *
 * <dir> holds one JPEG per source, named <slug>.jpg, downloaded from the `fetch` URL of its
 * record in scripts/commons-sources.json. Each finish is computed from the picture's own tones:
 *   holo    the print's ink becomes iridescent foil stamped on black card
 *   chrome  luminance bent through a mirror-metal curve; black sky stays black
 *   gold    the panel relaid in leaf, squares and seams showing, lapis optionally kept
 * Nothing is drawn by hand and no image model is involved.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

interface Opts {
  /** Fractional crop of the source before fitting: [left, top, width, height]. */
  crop?: [number, number, number, number];
  fit?: "cover" | "contain";
  position?: string;
  blur?: number;
  paper?: string;
  angle?: number;
  freq?: number;
  inkRange?: number;
  satInk?: number;
  gamma?: number;
  bands?: number;
  keep?: number;
  floor?: number;
  detail?: number;
  warm?: number;
  leaf?: number;
  contrast?: number;
  lift?: number;
  lapis?: number;
}

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
type Stop = [number, [number, number, number]];
function ramp(stops: Stop[], t: number): [number, number, number] {
  t = clamp(t);
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i]![0]) {
      const [t0, c0] = stops[i - 1]!, [t1, c1] = stops[i]!;
      const k = (t - t0) / (t1 - t0 || 1);
      return [mix(c0[0], c1[0], k), mix(c0[1], c1[1], k), mix(c0[2], c1[2], k)];
    }
  }
  return stops[stops.length - 1]![1];
}
// cheap value noise
function hash(x: number, y: number) { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }
function vnoise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return mix(mix(hash(xi, yi), hash(xi + 1, yi), u), mix(hash(xi, yi + 1), hash(xi + 1, yi + 1), u), v);
}
const fbm = (x: number, y: number) => vnoise(x, y) * 0.55 + vnoise(x * 2.1, y * 2.1) * 0.3 + vnoise(x * 4.3, y * 4.3) * 0.15;

async function load(src: string, W: number, H: number, o: Opts & { pad?: string }) {
  let img = sharp(src).rotate();
  if (o.crop) { // fractional crop [l, t, w, h] of the source before fitting
    const m = await sharp(src).metadata();
    const [l, t, w, h] = o.crop;
    const mw = m.width ?? W, mh = m.height ?? H;
    img = img.extract({ left: Math.round(l * mw), top: Math.round(t * mh), width: Math.round(w * mw), height: Math.round(h * mh) });
  }
  const fitted = img.resize(W, H, { fit: o.fit || "cover", position: o.position || "centre", background: o.pad || "#000000" }).removeAlpha();
  const rgb = await fitted.clone().raw().toBuffer();
  const blur = await fitted.clone().greyscale().blur(o.blur || 3).raw().toBuffer();
  return { rgb, blur };
}
const out = (buf: Buffer, W: number, H: number, file: string) => sharp(buf, { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 78, mozjpeg: true }).toFile(file);

/** Holographic foil: the print's ink becomes iridescent foil stamped on black card. */
async function holo(src: string, file: string, W: number, H: number, o: Opts) {
  const { rgb, blur } = await load(src, W, H, { ...o, pad: o.paper || "#efe6d6", blur: 14 });
  // paper level = bright percentile of luminance
  const hist = new Uint32Array(256);
  for (let i = 0; i < W * H; i++) hist[Math.round(0.2126 * rgb[i * 3] + 0.7152 * rgb[i * 3 + 1] + 0.0722 * rgb[i * 3 + 2]!)]++;
  let acc = 0, paper = 255; for (let v = 255; v >= 0; v--) { acc += hist[v]!; if (acc > W * H * 0.35) { paper = v; break; } }
  const buf = Buffer.alloc(W * H * 3);
  const A = o.angle ?? 0.9, F = o.freq ?? 2.2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!;
    const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0;
    // ink: darker than paper, or clearly coloured
    let ink = Math.max(smooth(0.04, o.inkRange ?? 0.42, (paper - L) / 255), smooth(0.22, 0.55, sat) * (o.satInk ?? 0.9));
    ink = Math.pow(ink, o.gamma ?? 0.8);
    const u = x / W, v = y / H;
    const wob = fbm(u * 3.2, v * 3.2);
    const t = (u * Math.cos(A) + v * Math.sin(A)) * F + wob * 0.9 + (blur[i]! / 255) * 0.35;
    // pastel iridescence + specular bands
    let cr = 0.5 + 0.5 * Math.cos(6.2832 * (t + 0.0)), cg = 0.5 + 0.5 * Math.cos(6.2832 * (t + 0.33)), cb = 0.5 + 0.5 * Math.cos(6.2832 * (t + 0.67));
    const spec = Math.pow(0.5 + 0.5 * Math.sin(6.2832 * (t * 2.3 + wob)), 6);
    const pastel = 0.42;
    cr = mix(cr, 1, pastel) + spec * 0.35; cg = mix(cg, 1, pastel) + spec * 0.35; cb = mix(cb, 1, pastel) + spec * 0.35;
    const grain = (hash(x, y) - 0.5) * 0.05;
    // faint emboss sheen on the card itself
    const card = 0.028 + 0.018 * wob;
    buf[i * 3] = clamp(card * 0.95 + cr * ink + grain * ink) * 255;
    buf[i * 3 + 1] = clamp(card * 0.95 + cg * ink + grain * ink) * 255;
    buf[i * 3 + 2] = clamp(card * 1.15 + cb * ink + grain * ink) * 255;
  }
  await out(buf, W, H, file);
}

/** Liquid chrome: luminance bent through a mirror-metal curve, cool reflections, black stays black. */
async function chrome(src: string, file: string, W: number, H: number, o: Opts) {
  const { rgb, blur } = await load(src, W, H, { ...o, blur: o.blur ?? 6 });
  const buf = Buffer.alloc(W * H * 3);
  const N = o.bands ?? 3, keep = o.keep ?? 0.12, floor = o.floor ?? 0.035;
  // stretch the lit part of the picture over the whole curve so flat greys still ripple
  const hist = new Uint32Array(256); let lit = 0;
  for (let i = 0; i < W * H; i++) if (blur[i]! / 255 > floor + 0.03) { hist[blur[i]!]++; lit++; }
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]!; if (acc > lit * 0.02) { lo = v; break; } }
  acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]!; if (acc > lit * 0.02) { hi = v; break; } }
  const stops: Stop[] = [[0, [3, 4, 8]], [0.2, [20, 27, 42]], [0.45, [96, 112, 140]], [0.62, [178, 192, 214]], [0.82, [238, 244, 252]], [1, [255, 255, 255]]];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const L = (0.2126 * rgb[i * 3] + 0.7152 * rgb[i * 3 + 1] + 0.0722 * rgb[i * 3 + 2]!) / 255;
    const B = blur[i]! / 255;
    const presence = smooth(floor, floor + 0.09, B);
    const m = clamp((mix(B, L, o.detail ?? 0.3) * 255 - lo) / Math.max(1, hi - lo));
    const wave = 0.5 - 0.5 * Math.cos(6.2832 * N * m);
    // shade follows the form a little, so spheres stay spheres
    let c = wave * (0.55 + 0.45 * m) * 0.92 + m * 0.08;
    c = clamp(c + Math.pow(wave, 10) * 0.3 * m);
    const col = ramp(stops, c);
    const warm = Math.exp(-Math.pow((c - 0.28) / 0.1, 2)) * (o.warm ?? 0.2);
    let r = col[0] * (1 + warm * 0.9), g = col[1] * (1 + warm * 0.35), b = col[2] * (1 - warm * 0.25);
    r = mix(r, rgb[i * 3]!, keep); g = mix(g, rgb[i * 3 + 1]!, keep); b = mix(b, rgb[i * 3 + 2]!, keep);
    buf[i * 3] = clamp(r / 255 * presence) * 255; buf[i * 3 + 1] = clamp(g / 255 * presence) * 255; buf[i * 3 + 2] = clamp(b / 255 * presence + 0.004) * 255;
  }
  await out(buf, W, H, file);
}

/** Gold leaf: the panel re-laid in leaf, squares and seams showing, original colour glowing through. */
async function gold(src: string, file: string, W: number, H: number, o: Opts) {
  const { rgb } = await load(src, W, H, { ...o, blur: 2 });
  const buf = Buffer.alloc(W * H * 3);
  const stops: Stop[] = [[0, [14, 8, 2]], [0.22, [70, 44, 8]], [0.45, [158, 112, 24]], [0.66, [222, 178, 66]], [0.85, [250, 226, 142]], [1, [255, 248, 214]]];
  const keep = o.keep ?? 0.3, S = o.leaf ?? Math.round(W / 9);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, r0 = rgb[i * 3]!, g0 = rgb[i * 3 + 1]!, b0 = rgb[i * 3 + 2]!;
    let L = (0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0) / 255;
    L = clamp((L - 0.5) * (o.contrast ?? 1.25) + 0.5 + (o.lift ?? 0.04));
    // leaf squares: each has its own tone; seams are slightly dark with a bright lip
    const jx = (vnoise(y / 40, 7.3) - 0.5) * 6, jy = (vnoise(x / 40, 3.1) - 0.5) * 6;
    const gx = (x + jx) / S, gy = (y + jy) / S;
    const cell = hash(Math.floor(gx), Math.floor(gy));
    const fx = gx - Math.floor(gx), fy = gy - Math.floor(gy);
    const edge = Math.min(fx, 1 - fx, fy, 1 - fy) * S;
    const seam = 1 - smooth(0, 2.2, edge);
    const tone = 1 + (cell - 0.5) * 0.14 - seam * 0.16 + (smooth(2.2, 4.5, edge) - smooth(4.5, 7, edge)) * 0.05;
    const crackle = (fbm(x / 9, y / 9) - 0.5) * 0.1 + (hash(x, y) - 0.5) * 0.05;
    const sweep = 0.1 * Math.sin((x * 0.8 + y) / (W * 0.42) * 3.1416);
    const t = clamp(L * tone + crackle * 0.6 + sweep * (0.4 + L));
    const col = ramp(stops, t);
    // lapis stays lapis: pixels that are clearly blue keep most of their own colour
    const blue = smooth(0.02, 0.16, (b0 - Math.max(r0, g0) * 0.92) / 255) * (o.lapis ?? 0);
    const k = mix(keep, 0.92, blue);
    buf[i * 3] = clamp(mix(col[0], r0 * (1 + blue * 0.1), k) / 255) * 255;
    buf[i * 3 + 1] = clamp(mix(col[1], g0 * (1 + blue * 0.1), k) / 255) * 255;
    buf[i * 3 + 2] = clamp(mix(col[2], b0 * (1 + blue * 0.35), k) / 255) * 255;
  }
  await out(buf, W, H, file);
}

const FINISH = { holo, chrome, gold };
const PLATE_W = 960, PLATE_H = 1200;
const JOBS: [keyof typeof FINISH, string, string, number, number, Opts][] = [
  ["holo", "besler-canna", "holo-canna", 1200, 1500, { crop: [0.05, 0.03, 0.9, 0.9] }],
  ["holo", "besler-crown-imperial", "holo-crown", PLATE_W, PLATE_H, { crop: [0.05, 0.03, 0.9, 0.88] }],
  ["holo", "redoute-gallica", "holo-rose", PLATE_W, PLATE_H, { crop: [0.08, 0.04, 0.84, 0.84] }],
  ["holo", "besler-oleander", "holo-oleander", PLATE_W, PLATE_H, { crop: [0.05, 0.03, 0.9, 0.88] }],
  ["chrome", "blue-marble", "chrome-earth", 1200, 1500, { fit: "contain", bands: 3.5 }],
  ["chrome", "saturn-rings", "chrome-saturn", 1600, 1200, { bands: 4 }],
  ["chrome", "earthrise", "chrome-earthrise", PLATE_W, PLATE_H, {}],
  ["chrome", "iapetus", "chrome-iapetus", PLATE_W, PLATE_H, { fit: "contain", bands: 3 }],
  ["gold", "martini-gabriel-lilies", "gold-angel", 1200, 1500, {}],
  ["gold", "wilton-right", "gold-wilton", PLATE_W, PLATE_H, { lapis: 1, keep: 0.28 }],
  ["gold", "martini-angel", "gold-gabriel", PLATE_W, PLATE_H, { keep: 0.22 }],
  ["gold", "wilton-edward", "gold-king", PLATE_W, PLATE_H, { keep: 0.3 }],
];
/** Untreated crops, shown as "references" next to the finished plates. */
const RAWS: [string, string, Opts["crop"] | null, "cover" | "contain"][] = [
  ["besler-canna", "src-canna", [0.05, 0.03, 0.9, 0.9], "cover"],
  ["blue-marble", "src-earth", null, "contain"],
  ["martini-gabriel-lilies", "src-angel", null, "cover"],
  ["redoute-gallica", "src-rose", [0.08, 0.04, 0.84, 0.84], "cover"],
  ["saturn-rings", "src-saturn", null, "contain"],
  ["wilton-right", "src-wilton", null, "cover"],
];

async function main() {
  const dir = process.env.PLATES_SRC;
  if (!dir) throw new Error("Set PLATES_SRC to the folder holding <slug>.jpg for each source in scripts/commons-sources.json");
  const outDir = join("public", "plates");
  mkdirSync(outDir, { recursive: true });
  for (const [kind, slug, name, w, h, o] of JOBS) {
    await FINISH[kind](join(dir, `${slug}.jpg`), join(outDir, `${name}.jpg`), w, h, o);
    console.log(`${name}  (${kind} of ${slug})`);
  }
  for (const [slug, name, crop, fit] of RAWS) {
    const src = join(dir, `${slug}.jpg`);
    let img = sharp(src).rotate();
    if (crop) {
      const m = await sharp(src).metadata();
      const mw = m.width ?? 720, mh = m.height ?? 900;
      img = img.extract({ left: Math.round(crop[0] * mw), top: Math.round(crop[1] * mh), width: Math.round(crop[2] * mw), height: Math.round(crop[3] * mh) });
    }
    await img.resize(720, 900, { fit, background: "#000" }).jpeg({ quality: 78, mozjpeg: true }).toFile(join(outDir, `${name}.jpg`));
    console.log(`${name}  (untreated ${slug})`);
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
