import { mkdirSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

export const FIXTURES = fileURLToPath(new URL("./.fixtures", import.meta.url));
/** E2E_IMAGE_PORT lets two runs at once each serve their own fixtures. */
export const IMAGE_HOST_PORT = Number(process.env.E2E_IMAGE_PORT ?? 4011);
export const IMAGE_HOST = `http://127.0.0.1:${IMAGE_HOST_PORT}`;

const PALETTES: [string, string, string][] = [
  ["#f4e9dc", "#c2512f", "#2b2b2b"], ["#fdf6ec", "#b5542b", "#3d405b"], ["#f6efe6", "#d17a3f", "#5a4a3f"],
  ["#efe6da", "#a8432a", "#1f2a2e"], ["#f9f1e7", "#c96a3d", "#6b8f71"], ["#ece3d6", "#9c3f24", "#2e3a3f"],
];

/** A product-like still life: background, floor, a "bottle" (the subject) and a sun. Unique per index. */
function svg(i: number, w: number, h: number): string {
  const [bg, fg, ac] = PALETTES[i % PALETTES.length]!;
  const cx = w * (0.3 + (0.4 * ((i * 37) % 10)) / 10);
  const cy = h * (0.35 + (0.3 * ((i * 53) % 10)) / 10);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="${ac}" stop-opacity="0.35"/></linearGradient></defs>
    <rect width="100%" height="100%" fill="url(#g)"/>
    <rect x="0" y="${h * 0.72}" width="${w}" height="${h * 0.28}" fill="${ac}" opacity="0.5"/>
    <ellipse cx="${cx}" cy="${cy + h * 0.18}" rx="${w * 0.16}" ry="${h * 0.03}" fill="#000" opacity="0.18"/>
    <rect x="${cx - w * 0.08}" y="${cy - h * 0.18}" width="${w * 0.16}" height="${h * 0.36}" rx="${w * 0.03}" fill="${fg}"/>
    <rect x="${cx - w * 0.05}" y="${cy - h * 0.24}" width="${w * 0.1}" height="${h * 0.07}" rx="8" fill="${ac}"/>
    <circle cx="${w * 0.85}" cy="${h * 0.15}" r="${w * (0.04 + (i % 7) * 0.005)}" fill="${fg}" opacity="0.6"/>
    <text x="12" y="${h - 12}" font-size="10" fill="${bg}">${i}</text>
  </svg>`;
}

/** Generate the fixture set once: 80 distinct JPEGs and a PNG logo. */
export async function ensureFixtures(): Promise<void> {
  if (existsSync(FIXTURES) && readdirSync(FIXTURES).length >= 81) return;
  mkdirSync(FIXTURES, { recursive: true });
  const sizes: [number, number][] = [[1080, 1350], [1200, 800], [900, 1200], [1600, 1000]];
  for (let i = 0; i < 80; i++) {
    const [w, h] = sizes[i % sizes.length]!;
    await sharp(Buffer.from(svg(i, w, h))).jpeg({ quality: 85 }).toFile(path.join(FIXTURES, `img_${String(i).padStart(2, "0")}.jpg`));
  }
  const logo = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="none"/><circle cx="200" cy="200" r="150" fill="#c2512f"/><text x="200" y="230" font-size="110" text-anchor="middle" fill="#fff" font-family="serif">A</text></svg>`;
  await sharp(Buffer.from(logo)).png().toFile(path.join(FIXTURES, "logo.png"));
}

/** Fixture paths img_<from>..img_<to-1>. */
export function images(from: number, to: number): string[] {
  return Array.from({ length: to - from }, (_, k) => path.join(FIXTURES, `img_${String(from + k).padStart(2, "0")}.jpg`));
}
