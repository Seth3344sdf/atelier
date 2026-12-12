import "server-only";
/**
 * Motion and sound in the library (C23): MP4, WebM, animated GIF, MP3 and WAV.
 * The asset's image is a poster frame (or a waveform for sound), so every image surface keeps
 * working; the playable file sits beside it. These assets are not analysed or embedded and their
 * taste signal is removed: they are not used for taste yet.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { serviceDb } from "../db";
import { IngestError, ingestImage, type IngestInput } from "../assets";
import { extractPalette } from "../image";
import { storage } from "../storage";

const run = promisify(execFile);
export const MAX_MEDIA_BYTES = 60 * 1024 * 1024;
export const MAX_MEDIA_SECONDS = 600;

export interface MediaType { kind: "video" | "audio"; mime: string; ext: string }

/** Type from the file's first bytes, never from its name or the browser's claim. */
export function sniffMedia(b: Buffer): MediaType | null {
  if (b.length < 12) return null;
  const ascii = (from: number, to: number) => b.subarray(from, to).toString("latin1");
  if (ascii(4, 8) === "ftyp") return { kind: "video", mime: "video/mp4", ext: "mp4" };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { kind: "video", mime: "video/webm", ext: "webm" };
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return { kind: "video", mime: "image/gif", ext: "gif" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return { kind: "audio", mime: "audio/wav", ext: "wav" };
  if (ascii(0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)) return { kind: "audio", mime: "audio/mpeg", ext: "mp3" };
  return null;
}
/** Is this GIF animated (more than one frame)? A still GIF stays an ordinary image. */
export function isAnimatedGif(b: Buffer): boolean {
  let frames = 0;
  for (let i = 0; i < b.length - 9 && frames < 2; i++) if (b[i] === 0x00 && b[i + 1] === 0x21 && b[i + 2] === 0xf9 && b[i + 3] === 0x04) frames++;
  return frames > 1;
}
export const isMediaUpload = (name: string, type: string) => /^(video|audio)\//.test(type) || /\.(mp4|m4v|mov|webm|mp3|wav)$/i.test(name);

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "";
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Duration and a poster image, with ffmpeg. Throws IngestError for files ffmpeg cannot read. */
export async function probeMedia(buffer: Buffer, type: MediaType): Promise<{ durationMs: number; poster: Buffer }> {
  const dir = await mkdtemp(join(tmpdir(), "atelier-media-"));
  const input = join(dir, `in.${type.ext}`), out = join(dir, "poster.jpg");
  try {
    await writeFile(input, buffer);
    let durationMs = 0;
    try {
      const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", input], { timeout: 20_000 });
      durationMs = Math.round((Number.parseFloat(stdout.trim()) || 0) * 1000);
    } catch {
      throw new IngestError("that file could not be read as video or sound");
    }
    if (durationMs > MAX_MEDIA_SECONDS * 1000) throw new IngestError(`clips can be up to ${MAX_MEDIA_SECONDS / 60} minutes long`);
    const args = type.kind === "audio"
      ? ["-y", "-v", "error", "-i", input, "-filter_complex", "color=c=0x131317:s=960x540[bg];[0:a]aformat=channel_layouts=mono,showwavespic=s=960x540:colors=0xf2efe8[w];[bg][w]overlay=format=auto", "-frames:v", "1", out]
      : ["-y", "-v", "error", "-ss", String(Math.min(1, durationMs / 2000)), "-i", input, "-frames:v", "1", "-vf", "scale='min(1600,iw)':-2", out];
    try {
      await run("ffmpeg", args, { timeout: 60_000 });
      return { durationMs, poster: await readFile(out) };
    } catch {
      throw new IngestError(type.kind === "audio" ? "that sound file could not be read" : "no picture could be read from that video");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Store a clip: poster through the normal image path (quota, dedupe, storage), then the playable file beside it. */
export async function ingestMedia(input: Omit<IngestInput, "skipJobs" | "generationId" | "hotlinkUrl">, filename: string): Promise<{ id: string; duplicate: boolean; media_kind: "video" | "audio" }> {
  if (input.buffer.byteLength > MAX_MEDIA_BYTES) throw new IngestError("File exceeds 60MB");
  const type = sniffMedia(input.buffer);
  if (!type) throw new IngestError("unsupported file (allowed: MP4, WebM, GIF, MP3, WAV)");
  const { durationMs, poster } = await probeMedia(input.buffer, type);
  const r = await ingestImage({ ...input, buffer: poster, caption: input.caption ?? filename.replace(/\.[a-z0-9]+$/i, "").slice(0, 200), allowAiTraining: false, skipJobs: true });
  if (r.duplicate) return { ...r, media_kind: type.kind };
  const sql = serviceDb();
  const path = `${input.workspaceId}/${r.id}_media.${type.ext}`;
  await storage().put("assets", path, input.buffer, type.mime);
  const palette = await extractPalette(poster, 6).catch(() => null);
  await sql`update assets set media_kind = ${type.kind}, media_path = ${path}, media_mime = ${type.mime}, duration_ms = ${durationMs},
    palette = ${palette ? sql.json(palette as never) : null}, tags = array_append(tags, ${type.kind === "audio" ? "audio" : "motion"}),
    processing = ${sql.json({ embed: "skipped", analyze: "skipped", note: "motion and sound are not used for taste yet" } as never)}
    where id = ${r.id}`;
  // Not used for taste yet: remove the signal the insert recorded.
  await sql`delete from taste_signals where asset_id = ${r.id}`.catch(() => undefined);
  return { ...r, media_kind: type.kind };
}
