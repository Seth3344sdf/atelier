import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { route, badRequest, notFound, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { asUser } from "@/lib/db";
import { loadAssetBytes, type AssetRow } from "@/lib/assets";

export const runtime = "nodejs";

/**
 * A magazine cover with its masthead: the generated picture with the title set on top as real type
 * (Instrument Serif), composed on the server. The image model never draws the letters.
 */
export const GET = route(async (req) => {
  const user = await apiUser();
  await rateLimit("export", user.id);
  const p = new URL(req.url).searchParams;
  const assetId = uuidParam(p.get("asset") ?? undefined);
  const title = (p.get("title") ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
  const line = (p.get("line") ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!title) throw badRequest("Give the cover a title");
  // Row Level Security decides whether this person may read the image.
  const [asset] = await asUser(user.id, (tx) => tx<Pick<AssetRow, "id" | "storage_path" | "hotlink_url" | "mime" | "license">[]>`
    select id, storage_path, hotlink_url, mime, license from assets where id = ${assetId} and status = 'active'`);
  if (!asset) throw notFound("Image not found");
  if (asset.license !== "generated") throw badRequest("Covers are made from generated images");
  const W = 1080, H = 1350;
  const { buffer } = await loadAssetBytes(asset);
  const bg = await sharp(buffer).rotate().resize(W, H, { fit: "cover" }).jpeg({ quality: 88 }).toBuffer();
  const dir = join(process.cwd(), "public", "quiz", "fonts");
  const [serif, mono] = await Promise.all([readFile(join(dir, "card-instrument-serif-400.woff")), readFile(join(dir, "card-ibm-plex-mono-400.woff"))]);
  const size = title.length <= 8 ? 260 : title.length <= 12 ? 190 : title.length <= 18 ? 140 : 108;
  const res = new ImageResponse(
    (
      <div style={{ display: "flex", width: W, height: H, position: "relative" }}>
        <img src={`data:image/jpeg;base64,${bg.toString("base64")}`} width={W} height={H} alt="" style={{ position: "absolute", top: 0, left: 0 }} />
        <div style={{ display: "flex", position: "absolute", top: 0, left: 0, width: W, height: 520, backgroundImage: "linear-gradient(180deg, rgba(0,0,0,0.55), rgba(0,0,0,0))" }} />
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", position: "absolute", top: 56, left: 0, width: W }}>
          <div style={{ display: "flex", fontFamily: "Instrument Serif", fontSize: size, lineHeight: 1, color: "#f2efe8", textTransform: "uppercase", letterSpacing: -2 }}>{title}</div>
          {line ? <div style={{ display: "flex", marginTop: 18, fontFamily: "IBM Plex Mono", fontSize: 22, letterSpacing: 4, color: "#f2efe8", textTransform: "uppercase" }}>{line}</div> : null}
        </div>
      </div>
    ),
    { width: W, height: H, fonts: [{ name: "Instrument Serif", data: serif, weight: 400, style: "normal" }, { name: "IBM Plex Mono", data: mono, weight: 400, style: "normal" }], headers: { "Cache-Control": "private, no-store" } },
  );
  if (p.get("download")) res.headers.set("Content-Disposition", `attachment; filename="cover-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png"`);
  return res;
});
