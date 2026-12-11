import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { env } from "./env";
import { HttpError } from "./http";
import { asUser } from "./db";
import { assertAssetQuota } from "./plan-limits";
import { enqueue } from "./jobs";
import { placeOnBoard } from "./assets";

// ---------------------------------------------------------------------------
// Openverse — CC0 / public domain by default; licence is stored per asset.
// ---------------------------------------------------------------------------

/** Licences we accept from Openverse. "by" only when the user explicitly opts in (attribution required). */
export const OPENVERSE_DEFAULT_LICENSES = ["cc0", "pdm"] as const;
export const OPENVERSE_BY_LICENSES = ["by"] as const;

const ovImage = z.object({
  id: z.string(),
  title: z.string().nullish(),
  url: z.string().url(),
  thumbnail: z.string().url().nullish(),
  foreign_landing_url: z.string().url().nullish(),
  creator: z.string().nullish(),
  creator_url: z.string().nullish(),
  license: z.string(),
  license_version: z.string().nullish(),
  license_url: z.string().nullish(),
  provider: z.string().nullish(),
  attribution: z.string().nullish(),
  width: z.number().nullish(),
  height: z.number().nullish(),
  tags: z.array(z.object({ name: z.string() })).nullish(),
});
export type OpenverseImage = z.infer<typeof ovImage>;

async function ovFetch(path: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${env().OPENVERSE_API_URL}${path}`, {
      headers: { "User-Agent": "Atelier/1.0 (stock search)", Accept: "application/json" },
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new HttpError(502, "openverse_unreachable", "Openverse is unreachable right now");
  }
  if (res.status === 404) throw new HttpError(404, "not_found", "Image not found on Openverse");
  if (!res.ok) throw new HttpError(502, "openverse_error", `Openverse error (${res.status})`);
  return res.json();
}

export async function openverseSearch(q: string, page: number, includeBy: boolean) {
  const licenses = includeBy ? [...OPENVERSE_DEFAULT_LICENSES, ...OPENVERSE_BY_LICENSES] : [...OPENVERSE_DEFAULT_LICENSES];
  const p = new URLSearchParams({ q, page: String(page), page_size: "20", license: licenses.join(","), mature: "false" });
  const data = z.object({ result_count: z.number(), page_count: z.number(), results: z.array(ovImage) }).parse(await ovFetch(`/images/?${p}`));
  return { ...data, results: data.results.filter((r) => licenses.includes(r.license as never)) };
}

/** Always re-read licence from Openverse server-side; never trust the client. */
export async function openverseDetail(id: string, includeBy: boolean): Promise<OpenverseImage & { atelierLicense: "cc0" | "cc_by" }> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "bad_request", "invalid Openverse id");
  return checkOpenverseLicense(ovImage.parse(await ovFetch(`/images/${id}/`)), includeBy);
}

/** Validate an Openverse image record that was saved earlier (the seed's offline mode). */
export function parseOpenverseImage(raw: unknown): OpenverseImage {
  return ovImage.parse(raw);
}

/** The licence gate: CC0 / Public Domain Mark always, CC BY only when the user opted in. */
export function checkOpenverseLicense(img: OpenverseImage, includeBy: boolean): OpenverseImage & { atelierLicense: "cc0" | "cc_by" } {
  if ((OPENVERSE_DEFAULT_LICENSES as readonly string[]).includes(img.license)) return { ...img, atelierLicense: "cc0" };
  if (includeBy && (OPENVERSE_BY_LICENSES as readonly string[]).includes(img.license)) return { ...img, atelierLicense: "cc_by" };
  throw new HttpError(422, "license_not_allowed", `Licence "${img.license}" is not allowed (CC0 / public domain only by default)`);
}

export function openverseAttribution(img: OpenverseImage): string {
  if (img.attribution) return img.attribution;
  const lic = img.license === "pdm"
    ? "Public Domain Mark"
    : img.license === "cc0"
      ? `CC0 ${img.license_version ?? "1.0"}`
      : `CC ${img.license.toUpperCase()} ${img.license_version ?? ""}`.trim();
  return `"${img.title ?? "Untitled"}"${img.creator ? ` by ${img.creator}` : ""} is marked with ${lic}.`;
}

// ---------------------------------------------------------------------------
// Unsplash — hotlink only, never copied to storage, attribution + download trigger.
// ---------------------------------------------------------------------------

const UNSPLASH_API = "https://api.unsplash.com";
const UTM = "utm_source=atelier&utm_medium=referral";

const usPhoto = z.object({
  id: z.string(),
  width: z.number(),
  height: z.number(),
  color: z.string().nullish(),
  description: z.string().nullish(),
  alt_description: z.string().nullish(),
  urls: z.object({ raw: z.string().url(), full: z.string().url(), regular: z.string().url(), small: z.string().url(), thumb: z.string().url() }),
  links: z.object({ html: z.string().url(), download_location: z.string().url() }),
  user: z.object({ name: z.string(), username: z.string(), links: z.object({ html: z.string().url() }) }),
  tags: z.array(z.object({ title: z.string() })).nullish(),
});
export type UnsplashPhoto = z.infer<typeof usPhoto>;

export function unsplashConfigured(): boolean {
  return Boolean(env().UNSPLASH_ACCESS_KEY);
}

async function usFetch(pathOrUrl: string): Promise<unknown> {
  if (!unsplashConfigured()) throw new HttpError(501, "not_configured", "Unsplash is not configured (UNSPLASH_ACCESS_KEY)");
  const url = pathOrUrl.startsWith("https://") ? pathOrUrl : `${UNSPLASH_API}${pathOrUrl}`;
  if (!url.startsWith(`${UNSPLASH_API}/`)) throw new HttpError(400, "bad_request", "invalid Unsplash URL");
  let res: Response;
  try {
    res = await fetch(url, { headers: { Authorization: `Client-ID ${env().UNSPLASH_ACCESS_KEY}`, "Accept-Version": "v1" }, signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new HttpError(502, "unsplash_unreachable", "Unsplash is unreachable right now");
  }
  if (!res.ok) throw new HttpError(502, "unsplash_error", `Unsplash error (${res.status})`);
  return res.json();
}

export async function unsplashSearch(q: string, page: number) {
  const p = new URLSearchParams({ query: q, page: String(page), per_page: "30", content_filter: "high" });
  return z.object({ total: z.number(), total_pages: z.number(), results: z.array(usPhoto) }).parse(await usFetch(`/search/photos?${p}`));
}

export async function unsplashPhoto(id: string): Promise<UnsplashPhoto> {
  if (!/^[A-Za-z0-9_-]{5,40}$/.test(id)) throw new HttpError(400, "bad_request", "invalid Unsplash id");
  return usPhoto.parse(await usFetch(`/photos/${id}`));
}

/** Per the Unsplash API guidelines, hit download_location whenever a photo is "used". */
export async function unsplashTriggerDownload(photo: UnsplashPhoto): Promise<void> {
  await usFetch(photo.links.download_location).catch((e) => console.warn("[unsplash] download trigger failed", e));
}

export function unsplashAttribution(photo: UnsplashPhoto): { text: string; photographerUrl: string; unsplashUrl: string; photoUrl: string } {
  return {
    text: `Photo by ${photo.user.name} on Unsplash`,
    photographerUrl: `${photo.user.links.html}?${UTM}`,
    unsplashUrl: `https://unsplash.com/?${UTM}`,
    photoUrl: `${photo.links.html}?${UTM}`,
  };
}

/** Insert a hotlinked Unsplash asset. No bytes are written to storage. */
export async function addUnsplashAsset(opts: { workspaceId: string; userId: string; photo: UnsplashPhoto; boardId?: string | null }): Promise<{ id: string; duplicate: boolean }> {
  const { photo } = opts;
  const attr = unsplashAttribution(photo);
  const existing = await asUser(opts.userId, (tx) => tx<{ id: string }[]>`
    select id from assets where workspace_id = ${opts.workspaceId} and origin = 'stock_unsplash' and source_page_url = ${attr.photoUrl} and status = 'active'`);
  if (existing[0]) return { id: existing[0].id, duplicate: true };
  await assertAssetQuota(opts.workspaceId);
  const id = randomUUID();
  const palette = photo.color ? [{ hex: photo.color.toLowerCase(), proportion: 1 }] : null;
  await asUser(opts.userId, (tx) => tx`
    insert into assets (id, workspace_id, created_by, origin, hotlink_url, source_url, source_page_url, source_title, width, height,
      mime, license, attribution_text, caption, tags, palette, processing)
    values (${id}, ${opts.workspaceId}, ${opts.userId}, 'stock_unsplash', ${photo.urls.regular}, ${photo.urls.regular}, ${attr.photoUrl},
      ${(photo.description ?? photo.alt_description ?? "Unsplash photo").slice(0, 500)}, ${photo.width}, ${photo.height}, 'image/jpeg', 'unsplash',
      ${`${attr.text} (${attr.photographerUrl})`}, ${photo.alt_description ?? null}, ${(photo.tags ?? []).map((t) => t.title.toLowerCase()).slice(0, 15)},
      ${palette ? tx.json(palette as never) : null}, ${tx.json({ embed: "queued", analyze: "queued", hotlinked: true } as never)})`);
  if (opts.boardId) await placeOnBoard(opts.workspaceId, opts.boardId, [id], opts.userId);
  await unsplashTriggerDownload(photo);
  await enqueue("embedAsset", { assetId: id }, opts.workspaceId);
  await enqueue("analyzeAsset", { assetId: id }, opts.workspaceId);
  return { id, duplicate: false };
}
