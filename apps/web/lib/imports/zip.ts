import "server-only";
import JSZip from "jszip";
import { MAX_IMAGE_BYTES } from "@atelier/shared";

export const MAX_ZIP_ENTRIES = 2000;
const IMAGE_EXT = /\.(jpe?g|png|webp|gif|avif)$/i;

export interface ZipImage {
  name: string;
  path: string;
  buffer: Buffer;
  meta: { sourceUrl?: string; sourcePageUrl?: string; title?: string; tags?: string[] };
}

export interface ZipSkip {
  name: string;
  reason: string;
}

/** Read one entry with a hard size cap, so a zip bomb can't exhaust memory. */
function readCapped(file: JSZip.JSZipObject, cap: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const stream = file.nodeStream("nodebuffer");
    stream.on("data", (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > cap) {
        done = true;
        stream.pause();
        stream.removeAllListeners("data");
        reject(new Error("exceeds 20MB"));
        return;
      }
      chunks.push(chunk);
    });
    stream.on("error", (e: Error) => {
      if (!done) reject(e);
      done = true;
    });
    stream.on("end", () => {
      if (!done) resolve(Buffer.concat(chunks));
      done = true;
    });
  });
}

type MetaRecord = Record<string, unknown>;

/**
 * Export formats differ (Cosmos, Are.na, Pinterest's own data export…), so we
 * look for any JSON/CSV manifest that maps a filename to a source URL. Only
 * metadata the user exported themselves is read — nothing is fetched.
 */
function indexManifest(records: MetaRecord[]): Map<string, ZipImage["meta"]> {
  const out = new Map<string, ZipImage["meta"]>();
  const str = (r: MetaRecord, keys: string[]) => {
    for (const k of keys) {
      const v = r[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return undefined;
  };
  for (const r of records) {
    const file = str(r, ["filename", "file", "file_name", "image", "path", "name"]);
    if (!file) continue;
    const base = file.split("/").pop()!.toLowerCase();
    const tagsRaw = r.tags;
    out.set(base, {
      sourceUrl: str(r, ["source_url", "image_url", "url", "src"]),
      sourcePageUrl: str(r, ["source_page_url", "page_url", "link", "source", "website"]),
      title: str(r, ["title", "description", "caption", "note"]),
      tags: Array.isArray(tagsRaw) ? tagsRaw.filter((t): t is string => typeof t === "string").slice(0, 20) : undefined,
    });
  }
  return out;
}

function parseCsv(text: string): MetaRecord[] {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const header = lines.shift()?.split(",").map((h) => h.trim().replace(/^"|"$/g, "").toLowerCase());
  if (!header) return [];
  return lines.map((line) => {
    const cells = line.match(/("([^"]|"")*"|[^,]*)(,|$)/g)?.map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"')) ?? [];
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""]));
  });
}

function isSafeHttpUrl(u: string | undefined): string | undefined {
  if (!u) return undefined;
  try {
    const url = new URL(u);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export async function readZipImages(data: Buffer): Promise<{ images: ZipImage[]; skipped: ZipSkip[] }> {
  const zip = await JSZip.loadAsync(data);
  const entries = Object.values(zip.files).filter((f) => !f.dir && !f.name.startsWith("__MACOSX/") && !f.name.split("/").pop()!.startsWith("."));
  if (entries.length > MAX_ZIP_ENTRIES) throw new Error(`ZIP has more than ${MAX_ZIP_ENTRIES} files`);

  const manifestRecords: MetaRecord[] = [];
  for (const f of entries.filter((e) => /\.(json|csv)$/i.test(e.name))) {
    try {
      const text = (await readCapped(f, 5 * 1024 * 1024)).toString("utf8");
      if (f.name.toLowerCase().endsWith(".csv")) manifestRecords.push(...parseCsv(text));
      else {
        const j = JSON.parse(text) as unknown;
        const arr = Array.isArray(j) ? j : j && typeof j === "object" ? Object.values(j as MetaRecord).find(Array.isArray) ?? [] : [];
        for (const r of arr as unknown[]) if (r && typeof r === "object") manifestRecords.push(r as MetaRecord);
      }
    } catch {
      // Ignore unreadable manifests; images still import.
    }
  }
  const manifest = indexManifest(manifestRecords);

  const images: ZipImage[] = [];
  const skipped: ZipSkip[] = [];
  for (const f of entries) {
    const name = f.name.split("/").pop()!;
    if (/\.(json|csv|txt|html?)$/i.test(name)) continue;
    if (!IMAGE_EXT.test(name)) {
      skipped.push({ name, reason: "not an image" });
      continue;
    }
    try {
      const buffer = await readCapped(f, MAX_IMAGE_BYTES);
      const m = manifest.get(name.toLowerCase()) ?? {};
      images.push({
        name,
        path: f.name,
        buffer,
        meta: { ...m, sourceUrl: isSafeHttpUrl(m.sourceUrl), sourcePageUrl: isSafeHttpUrl(m.sourcePageUrl) },
      });
    } catch (e) {
      skipped.push({ name, reason: e instanceof Error ? e.message : "unreadable" });
    }
  }
  return { images, skipped };
}
