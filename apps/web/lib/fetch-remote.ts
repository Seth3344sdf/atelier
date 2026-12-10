import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { MAX_IMAGE_BYTES } from "@atelier/shared";
import { env } from "./env";

export class RemoteFetchError extends Error {}

function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
    );
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivateIp(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
}

function devAllowed(host: string): boolean {
  const e = env();
  if (e.NODE_ENV === "production" || !e.REMOTE_FETCH_ALLOW_HOSTS) return false;
  return e.REMOTE_FETCH_ALLOW_HOSTS.split(",").map((h) => h.trim()).includes(host);
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new RemoteFetchError("invalid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new RemoteFetchError("only http(s) URLs are allowed");
  if (url.username || url.password) throw new RemoteFetchError("credentials in URL are not allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (devAllowed(host)) return url;
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) throw new RemoteFetchError("private host");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addrs.length === 0) throw new RemoteFetchError("host does not resolve");
  if (addrs.some((a) => isPrivateIp(a.address))) throw new RemoteFetchError("private address");
  return url;
}

/**
 * Server-side download of a single user-chosen image URL. SSRF-safe (public
 * hosts only, redirects re-checked), image MIME allowlist, 20MB cap enforced
 * while streaming. Sends no cookies or credentials.
 */
export async function fetchImage(raw: string, opts: { maxBytes?: number; referer?: string } = {}): Promise<{ buffer: Buffer; contentType: string; finalUrl: string }> {
  const maxBytes = opts.maxBytes ?? MAX_IMAGE_BYTES;
  let current = raw;
  for (let hop = 0; hop < 4; hop++) {
    const url = await assertPublicUrl(current);
    const res = await fetch(url, {
      redirect: "manual",
      headers: {
        "User-Agent": "AtelierImageSaver/1.0 (+user-initiated single image save)",
        Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9",
        ...(opts.referer ? { Referer: opts.referer } : {}),
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) throw new RemoteFetchError("redirect without location");
      current = new URL(loc, url).toString();
      continue;
    }
    if (!res.ok || !res.body) throw new RemoteFetchError(`source responded ${res.status}`);
    const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (contentType && !contentType.startsWith("image/")) throw new RemoteFetchError(`not an image (${contentType})`);
    if (contentType === "image/svg+xml") throw new RemoteFetchError("SVG is not supported");
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > maxBytes) throw new RemoteFetchError("image exceeds 20MB");
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new RemoteFetchError("image exceeds 20MB");
      }
      chunks.push(value);
    }
    return { buffer: Buffer.concat(chunks), contentType, finalUrl: url.toString() };
  }
  throw new RemoteFetchError("too many redirects");
}
