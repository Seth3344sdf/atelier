import { route, notFound, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { asUser } from "@/lib/db";
import { storage } from "@/lib/storage";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** The playable file of a motion or sound asset, for members of its workspace only. Supports Range so players can seek. */
export const GET = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const [a] = await asUser(user.id, (tx) => tx<{ media_path: string | null; media_mime: string | null }[]>`
    select media_path, media_mime from assets where id = ${id} and status = 'active' and media_kind <> 'image'`);
  if (!a?.media_path) throw notFound();
  const data = await storage().get("assets", a.media_path);
  const headers: Record<string, string> = { "Content-Type": a.media_mime ?? "application/octet-stream", "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=600", "X-Content-Type-Options": "nosniff" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, data.byteLength - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), data.byteLength - 1) : data.byteLength - 1;
    if (start > end || start >= data.byteLength) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${data.byteLength}` } });
    return new Response(new Uint8Array(data.subarray(start, end + 1)), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${data.byteLength}`, "Content-Length": String(end - start + 1) } });
  }
  return new Response(new Uint8Array(data), { headers: { ...headers, "Content-Length": String(data.byteLength) } });
});
