import { readFile } from "node:fs/promises";
import { NextResponse, type NextRequest } from "next/server";
import { localFilePath, verifyLocalSignature, type Bucket } from "@/lib/storage";

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", zip: "application/zip" };

/** Serves local-driver files behind HMAC-signed, expiring URLs (private buckets). */
export async function GET(req: NextRequest, { params }: { params: Promise<{ bucket: string; path: string[] }> }) {
  const { bucket, path } = await params;
  if (bucket !== "assets" && bucket !== "exports") return new NextResponse("Not found", { status: 404 });
  const rel = path.map(decodeURIComponent).join("/");
  const u = new URL(req.url);
  const exp = Number(u.searchParams.get("exp"));
  const sig = u.searchParams.get("sig") ?? "";
  if (!verifyLocalSignature(bucket, rel, exp, sig)) return new NextResponse("Forbidden", { status: 403 });
  try {
    const data = await readFile(localFilePath(bucket as Bucket, rel));
    const ext = rel.split(".").pop()?.toLowerCase() ?? "";
    const dl = u.searchParams.get("dl");
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "Content-Type": TYPES[ext] ?? "application/octet-stream",
        "Cache-Control": "private, max-age=3600",
        ...(dl ? { "Content-Disposition": `attachment; filename="${dl.replace(/[^\w.\-]/g, "_")}"` } : {}),
      },
    });
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
}
