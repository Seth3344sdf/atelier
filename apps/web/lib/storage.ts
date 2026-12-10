import "server-only";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { env } from "./env";
import { hmac, safeEqual } from "./crypto";
import { supabaseAdmin } from "./supabase/server";

export type Bucket = "assets" | "exports";

export interface StorageDriver {
  put(bucket: Bucket, path: string, data: Buffer, contentType: string): Promise<void>;
  get(bucket: Bucket, path: string): Promise<Buffer>;
  remove(bucket: Bucket, paths: string[]): Promise<void>;
  signedUrl(bucket: Bucket, path: string, expiresInSeconds?: number, downloadName?: string): Promise<string>;
  signedUrls(bucket: Bucket, paths: string[], expiresInSeconds?: number): Promise<Map<string, string>>;
}

function safeJoin(root: string, ...parts: string[]): string {
  const base = resolve(root);
  const full = resolve(base, ...parts);
  if (full !== base && !full.startsWith(base + sep)) throw new Error("path traversal");
  return full;
}

/** Local filesystem driver; URLs are HMAC-signed and served by /api/files. */
class LocalStorage implements StorageDriver {
  constructor(private root: string) {}
  async put(bucket: Bucket, path: string, data: Buffer) {
    const file = safeJoin(this.root, bucket, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  async get(bucket: Bucket, path: string) {
    return readFile(safeJoin(this.root, bucket, path));
  }
  async remove(bucket: Bucket, paths: string[]) {
    await Promise.all(paths.map((p) => rm(safeJoin(this.root, bucket, p), { force: true })));
  }
  async signedUrl(bucket: Bucket, path: string, expiresInSeconds = 3600, downloadName?: string) {
    const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
    const sig = signLocal(bucket, path, exp);
    const dl = downloadName ? `&dl=${encodeURIComponent(downloadName)}` : "";
    return `/api/files/${bucket}/${path.split("/").map(encodeURIComponent).join("/")}?exp=${exp}&sig=${sig}${dl}`;
  }
  async signedUrls(bucket: Bucket, paths: string[], expiresInSeconds = 3600) {
    const out = new Map<string, string>();
    for (const p of paths) out.set(p, await this.signedUrl(bucket, p, expiresInSeconds));
    return out;
  }
}

export function signLocal(bucket: string, path: string, exp: number): string {
  return hmac(`${bucket}/${path}:${exp}`, "storage");
}

export function verifyLocalSignature(bucket: string, path: string, exp: number, sig: string): boolean {
  if (!Number.isFinite(exp) || exp < Date.now() / 1000) return false;
  return safeEqual(signLocal(bucket, path, exp), sig);
}

export function localFilePath(bucket: Bucket, path: string): string {
  return safeJoin(env().LOCAL_STORAGE_DIR, bucket, path);
}

class SupabaseStorage implements StorageDriver {
  async put(bucket: Bucket, path: string, data: Buffer, contentType: string) {
    const { error } = await supabaseAdmin().storage.from(bucket).upload(path, data, { contentType, upsert: true });
    if (error) throw new Error(`storage upload failed: ${error.message}`);
  }
  async get(bucket: Bucket, path: string) {
    const { data, error } = await supabaseAdmin().storage.from(bucket).download(path);
    if (error || !data) throw new Error(`storage download failed: ${error?.message}`);
    return Buffer.from(await data.arrayBuffer());
  }
  async remove(bucket: Bucket, paths: string[]) {
    if (paths.length === 0) return;
    const { error } = await supabaseAdmin().storage.from(bucket).remove(paths);
    if (error) throw new Error(`storage remove failed: ${error.message}`);
  }
  async signedUrl(bucket: Bucket, path: string, expiresInSeconds = 3600, downloadName?: string) {
    const { data, error } = await supabaseAdmin()
      .storage.from(bucket)
      .createSignedUrl(path, expiresInSeconds, downloadName ? { download: downloadName } : undefined);
    if (error || !data) throw new Error(`signed url failed: ${error?.message}`);
    return data.signedUrl;
  }
  async signedUrls(bucket: Bucket, paths: string[], expiresInSeconds = 3600) {
    const out = new Map<string, string>();
    if (paths.length === 0) return out;
    const { data, error } = await supabaseAdmin().storage.from(bucket).createSignedUrls(paths, expiresInSeconds);
    if (error || !data) throw new Error(`signed urls failed: ${error?.message}`);
    for (const d of data) if (d.path && d.signedUrl) out.set(d.path, d.signedUrl);
    return out;
  }
}

let driver: StorageDriver | null = null;
export function storage(): StorageDriver {
  driver ??= env().storageDriver === "supabase" ? new SupabaseStorage() : new LocalStorage(env().LOCAL_STORAGE_DIR);
  return driver;
}

/** Absolute URL for a stored object (needed when sending references to AI providers). */
export async function absoluteSignedUrl(bucket: Bucket, path: string, expiresInSeconds = 3600): Promise<string> {
  const u = await storage().signedUrl(bucket, path, expiresInSeconds);
  return u.startsWith("http") ? u : `${env().APP_URL}${u}`;
}

export { join as joinPath };
