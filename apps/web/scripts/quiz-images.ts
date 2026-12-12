/**
 * Builds the quiz image set in public/quiz from scripts/quiz-sources.json.
 *
 *   pnpm tsx --conditions=react-server scripts/quiz-images.ts            fetch what is missing, rebuild the manifest
 *   pnpm tsx --conditions=react-server scripts/quiz-images.ts --force    fetch everything again
 *
 * For every source it asks the Wikimedia Commons API (the official API, one file per request) for
 * the file's current licence and refuses anything that is not "Public domain" or "CC0", so a
 * licence that changed since the list was curated stops the build. The picture is stored as a
 * 1200px JPEG (plus a 720px copy for the quiz), its palette is measured from the pixels, and the axis labels written by
 * scripts/quiz-label.ts (scripts/quiz-labels.json) are merged in. Nothing is scraped: each file
 * was chosen by hand and is credited on /credits.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { extractPalette } from "../lib/image";
import { AXES, zeroVector, type AxisVector, type Domain, type QuizImage } from "../lib/dna/axes";

interface Source {
  id: string;
  domain: Domain;
  title: string;
  creator: string;
  year: string;
  license: string;
  commons_title: string;
  page: string;
  original: string;
  /** Fractional crop of the source before resizing: [left, top, width, height]. Used to trim film borders. */
  crop?: [number, number, number, number];
}

const UA = "AtelierQuizSetBuilder/1.0 (one-off public-domain image set; low volume)";
const OUT = join(process.cwd(), "public", "quiz");
const sources = JSON.parse(readFileSync(join(process.cwd(), "scripts", "quiz-sources.json"), "utf8")) as Source[];
const labelsFile = join(process.cwd(), "scripts", "quiz-labels.json");
const labels = existsSync(labelsFile) ? (JSON.parse(readFileSync(labelsFile, "utf8")) as Record<string, AxisVector>) : {};
const force = process.argv.includes("--force");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string): Promise<Response> {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (r.ok) return r;
    await sleep(5000 * (i + 1));
  }
  throw new Error(`could not fetch ${url}`);
}

async function fetchOne(s: Source): Promise<Buffer> {
  const api = "https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=1280&iiextmetadatafilter=LicenseShortName&titles=" + encodeURIComponent(s.commons_title);
  const j = (await (await get(api)).json()) as { query?: { pages?: Record<string, { imageinfo?: { thumburl?: string; url: string; extmetadata?: { LicenseShortName?: { value: string } } }[] }> } };
  const info = Object.values(j.query?.pages ?? {})[0]?.imageinfo?.[0];
  if (!info) throw new Error(`${s.id}: not found on Commons: ${s.commons_title}`);
  const licence = info.extmetadata?.LicenseShortName?.value ?? "";
  if (!/^(public domain|cc0)/i.test(licence)) throw new Error(`${s.id}: licence is now "${licence}", not public domain or CC0. Remove it from quiz-sources.json.`);
  const buf = Buffer.from(await (await get(info.thumburl ?? info.url)).arrayBuffer());
  let img = sharp(buf).rotate();
  if (s.crop) {
    const m = await sharp(buf).metadata();
    const [l, t, w, h] = s.crop;
    img = img.extract({ left: Math.round(l * (m.width ?? 0)), top: Math.round(t * (m.height ?? 0)), width: Math.round(w * (m.width ?? 0)), height: Math.round(h * (m.height ?? 0)) });
  }
  return img.resize(1200, 1200, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 82, mozjpeg: true }).toBuffer();
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const manifest: QuizImage[] = [];
  for (const s of sources) {
    const file = join(OUT, `${s.id}.jpg`);
    if (force || !existsSync(file)) {
      writeFileSync(file, await fetchOne(s));
      console.log("fetched", s.id, s.title);
      await sleep(1200);
    }
    const buf = readFileSync(file);
    // A smaller copy for the quiz itself, where two pictures share the screen and speed matters.
    const small = join(OUT, `${s.id}-s.jpg`);
    if (force || !existsSync(small)) writeFileSync(small, await sharp(buf).resize(720, 720, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 76, mozjpeg: true }).toBuffer());
    const meta = await sharp(buf).metadata();
    const axes = zeroVector();
    for (const a of AXES) axes[a] = labels[s.id]?.[a] ?? 0;
    manifest.push({
      id: s.id,
      src: `/quiz/${s.id}.jpg`,
      small: `/quiz/${s.id}-s.jpg`,
      width: meta.width ?? 0,
      height: meta.height ?? 0,
      domain: s.domain,
      title: s.title,
      creator: s.creator,
      year: s.year,
      license: /^cc0/i.test(s.license) ? "CC0" : "Public domain",
      page: s.page,
      original: s.original,
      axes,
      palette: await extractPalette(buf),
      alt: `${s.title}, ${s.creator}, ${s.year}`,
    });
  }
  writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 1) + "\n");
  const unlabelled = manifest.filter((m) => AXES.every((a) => m.axes[a] === 0)).length;
  console.log(`manifest: ${manifest.length} images${unlabelled ? `, ${unlabelled} without axis labels (run scripts/quiz-label.ts)` : ""}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
