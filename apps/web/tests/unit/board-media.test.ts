/** Motion and sound assets (C23): type sniffing, poster and duration through ffmpeg, storage, and staying out of taste. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { serviceDb } from "@/lib/db";
import { withUrls, type AssetRow, ASSET_COLUMNS } from "@/lib/assets";
import { storage } from "@/lib/storage";
import { formatDuration, ingestMedia, isAnimatedGif, isMediaUpload, probeMedia, sniffMedia } from "@/lib/board/media";

process.env.LLM_PROVIDER = "local";
process.env.EMBEDDING_PROVIDER = "local";

const dir = mkdtempSync(join(tmpdir(), "atelier-media-test-"));
const make = (name: string, args: string[]) => {
  execFileSync("ffmpeg", ["-y", "-v", "error", ...args, join(dir, name)]);
  return readFileSync(join(dir, name));
};
let mp4: Buffer, webm: Buffer, gif: Buffer, wav: Buffer, mp3: Buffer;
let user: string, ws: string;

beforeAll(async () => {
  mp4 = make("clip.mp4", ["-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=10", "-pix_fmt", "yuv420p"]);
  webm = make("clip.webm", ["-f", "lavfi", "-i", "testsrc=duration=1:size=160x120:rate=10"]);
  gif = make("loop.gif", ["-f", "lavfi", "-i", "testsrc=duration=1:size=120x90:rate=5"]);
  wav = make("tone.wav", ["-f", "lavfi", "-i", "sine=frequency=440:duration=3"]);
  mp3 = make("tone.mp3", ["-f", "lavfi", "-i", "sine=frequency=330:duration=2"]);
  const [u] = await serviceDb()<{ id: string }[]>`insert into auth.users (email) values (${`media-${Date.now()}-${Math.floor(Math.random() * 1e5)}@test.local`}) returning id`;
  user = u!.id;
  ws = (await serviceDb()<{ id: string }[]>`select id from workspaces where owner_id = ${user}`)[0]!.id;
}, 60_000);
afterAll(async () => {
  await serviceDb()`delete from workspaces where id = ${ws}`;
  await serviceDb()`delete from auth.users where id = ${user}`;
});

describe("type and duration", () => {
  it("recognises files by their bytes, not their names", async () => {
    expect(sniffMedia(mp4)).toMatchObject({ kind: "video", ext: "mp4" });
    expect(sniffMedia(webm)).toMatchObject({ kind: "video", ext: "webm" });
    expect(sniffMedia(gif)).toMatchObject({ kind: "video", ext: "gif" });
    expect(sniffMedia(wav)).toMatchObject({ kind: "audio", ext: "wav" });
    expect(sniffMedia(mp3)).toMatchObject({ kind: "audio", ext: "mp3" });
    expect(sniffMedia(Buffer.from("<script>alert(1)</script> not media at all"))).toBeNull();
    expect(sniffMedia(await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).png().toBuffer())).toBeNull();
    expect(isAnimatedGif(gif)).toBe(true);
    expect(isAnimatedGif(await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).gif().toBuffer())).toBe(false);
    expect(isMediaUpload("a.MP4", "")).toBe(true);
    expect(isMediaUpload("a.jpg", "image/jpeg")).toBe(false);
    expect(formatDuration(125_400)).toBe("2:05");
    expect(formatDuration(null)).toBe("");
  });
  it("reads the duration and makes a poster frame or a waveform", async () => {
    const v = await probeMedia(mp4, sniffMedia(mp4)!);
    expect(Math.round(v.durationMs / 100)).toBe(20);
    expect((await sharp(v.poster).metadata()).width).toBe(320);
    const a = await probeMedia(wav, sniffMedia(wav)!);
    expect(Math.round(a.durationMs / 1000)).toBe(3);
    expect((await sharp(a.poster).metadata()).width).toBe(960);
    await expect(probeMedia(Buffer.concat([Buffer.from("....ftypisom"), Buffer.alloc(200)]), { kind: "video", mime: "video/mp4", ext: "mp4" })).rejects.toThrow(/could not be read/);
  });
});

describe("in the library", () => {
  it("stores a poster as the image and the clip beside it, with the same origin and licence fields, outside taste", async () => {
    const r = await ingestMedia({ workspaceId: ws, userId: user, buffer: mp4, origin: "upload", license: "owned", isBrandOwned: true }, "Launch teaser.mp4");
    expect(r.media_kind).toBe("video");
    const [a] = await serviceDb()<(AssetRow & { embedding: string | null })[]>`select ${serviceDb().unsafe(ASSET_COLUMNS)}, embedding::text as embedding from assets where id = ${r.id}`;
    expect(a).toMatchObject({ media_kind: "video", media_mime: "video/mp4", origin: "upload", license: "owned", caption: "Launch teaser", allow_ai_training: false, analysis: null, embedding: null });
    expect(Math.round(a!.duration_ms! / 100)).toBe(20);
    expect(a!.tags).toContain("motion");
    expect(a!.palette!.length).toBeGreaterThan(0);
    expect((await storage().get("assets", a!.media_path!)).byteLength).toBe(mp4.byteLength);
    expect((await sharp(await storage().get("assets", a!.storage_path!)).metadata()).width).toBe(320);
    const [withUrl] = await withUrls([a!]);
    expect(withUrl!.media_url).toBe(`/api/assets/${r.id}/media`);
    expect(withUrl!.thumb_url).toBeTruthy();
    // Not used for taste yet: no signal, no analysis, no embedding.
    expect(await serviceDb()`select 1 from taste_signals where asset_id = ${r.id}`).toHaveLength(0);
    // The same clip again is the same asset.
    expect((await ingestMedia({ workspaceId: ws, userId: user, buffer: mp4, origin: "upload", license: "owned" }, "again.mp4")).duplicate).toBe(true);
  });
  it("keeps sound as a waveform image with its duration, and refuses what it cannot read", async () => {
    const r = await ingestMedia({ workspaceId: ws, userId: user, buffer: mp3, origin: "upload", license: "third_party_saved" }, "voice note.mp3");
    const [a] = await serviceDb()<{ media_kind: string; duration_ms: number; license: string; tags: string[] }[]>`select media_kind, duration_ms, license, tags from assets where id = ${r.id}`;
    expect(a).toMatchObject({ media_kind: "audio", license: "third_party_saved" });
    expect(Math.round(a!.duration_ms / 1000)).toBe(2);
    expect(a!.tags).toContain("audio");
    await expect(ingestMedia({ workspaceId: ws, userId: user, buffer: Buffer.from("plain text pretending"), origin: "upload", license: "owned" }, "x.mp4")).rejects.toThrow(/unsupported file/);
    // Ordinary images are untouched by all this.
    const [img] = await withUrls([{ id: "x", storage_path: null, thumb_path: null, hotlink_url: "https://example.com/a.jpg" }]);
    expect(img!.media_url).toBeNull();
  });
});
