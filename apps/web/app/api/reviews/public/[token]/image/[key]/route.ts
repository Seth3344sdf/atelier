import { NextResponse } from "next/server";
import sharp from "sharp";
import { route, clientIp } from "@/lib/http";
import { loadPublicImage, resolvePublicLink, type ImageVariant } from "@/lib/reviews/links";
import { reviewRateLimit } from "@/lib/reviews/limits";
import { passcodeSatisfied } from "@/lib/reviews/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ token: string; key: string }> };

const gone = () => new NextResponse(null, { status: 404, headers: { "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" } });

/**
 * One image of a share link, streamed by the server. The storage location is never exposed, so
 * revoking the link (or its expiry) ends access at once, and an image is only served while it is
 * on the link and still allowed to be shared. ?v=previous|logo, ?size=thumb|full, ?download=1.
 */
export const GET = route<Ctx>(async (req, { params }) => {
  const { token, key } = await params;
  await reviewRateLimit("image", clientIp(req));
  const link = await resolvePublicLink(token);
  if (!link || !(await passcodeSatisfied(link))) return gone();
  const sp = new URL(req.url).searchParams;
  const v = sp.get("v");
  const variant: ImageVariant = v === "previous" || v === "logo" ? v : "current";
  const download = sp.get("download") === "1" && link.allow_download && variant === "current";
  const size = sp.get("size") === "thumb" ? "thumb" : "full";
  const index = /^\d{1,3}$/.test(key) ? Number(key) : -1;
  const img = await loadPublicImage(link, index, variant, size);
  if (!img) return gone();
  let body = img.buffer;
  let mime = img.mime;
  if (size === "full" && !download) {
    // A screen-sized copy for viewing; the original only leaves through an allowed download.
    body = await sharp(img.buffer).rotate().resize(variant === "logo" ? 480 : 1800, variant === "logo" ? 480 : 1800, { fit: "inside", withoutEnlargement: true }).webp({ quality: 86 }).toBuffer();
    mime = "image/webp";
  }
  const headers: Record<string, string> = {
    "Content-Type": mime,
    "Cache-Control": "private, max-age=120",
    "X-Robots-Tag": "noindex, nofollow, noimageindex",
    "X-Content-Type-Options": "nosniff",
  };
  if (download) headers["Content-Disposition"] = `attachment; filename="image-${index + 1}.${mime.split("/")[1] ?? "jpg"}"`;
  return new NextResponse(new Uint8Array(body), { headers });
});
