import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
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
