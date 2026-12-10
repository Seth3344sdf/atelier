import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "./env";

export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function hmac(data: string, purpose: string): string {
  return createHmac("sha256", `${purpose}:${env().AUTH_SECRET}`).update(data).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Tokens (magic links, extension tokens, invites) are stored only as hashes. */
export function hashToken(token: string): string {
  return sha256Hex(`${env().AUTH_SECRET}:${token}`);
}

function sealKey(purpose: string): Buffer {
  return createHash("sha256").update(`seal:${purpose}:${env().AUTH_SECRET}`).digest();
}

/** AES-256-GCM seal for short-lived secrets kept only in httpOnly cookies (e.g. an Are.na OAuth token). */
export function seal(plaintext: string, purpose: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sealKey(purpose), iv);
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
}

export function unseal(sealed: string, purpose: string): string | null {
  try {
    const raw = Buffer.from(sealed, "base64url");
    const d = createDecipheriv("aes-256-gcm", sealKey(purpose), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
