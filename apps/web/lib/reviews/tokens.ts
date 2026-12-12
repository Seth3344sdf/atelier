import "server-only";
/**
 * Share-link secrets.
 *  - the token is 256 random bits; only its hash is used for lookup, and a sealed copy lets an
 *    editor copy the link again (it cannot be read without the server key)
 *  - a passcode is stored as a salted scrypt hash
 *  - a reviewer who entered the passcode holds an httpOnly cookie bound to that link and that hash,
 *    so changing or removing the passcode, or revoking the link, ends every open session
 */
import { randomBytes, scryptSync } from "node:crypto";
import { hashToken, hmac, randomToken, safeEqual, seal, unseal } from "../crypto";

const SEAL_PURPOSE = "review-link";

export function newLinkToken(): { token: string; hash: string; sealed: string } {
  const token = randomToken(32);
  return { token, hash: hashToken(token), sealed: seal(token, SEAL_PURPOSE) };
}

export const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;
export const linkTokenHash = (token: string): string | null => (TOKEN_RE.test(token) ? hashToken(token) : null);
export const openSealedToken = (sealed: string): string | null => unseal(sealed, SEAL_PURPOSE);

export function hashPasscode(passcode: string): string {
  const salt = randomBytes(16);
  return `${salt.toString("base64url")}.${scryptSync(passcode, salt, 32).toString("base64url")}`;
}

export function passcodeMatches(passcode: string, stored: string): boolean {
  const [salt, digest] = stored.split(".");
  if (!salt || !digest) return false;
  return safeEqual(scryptSync(passcode, Buffer.from(salt, "base64url"), 32).toString("base64url"), digest);
}

export const passCookieName = (linkId: string) => `rv_${linkId.replace(/-/g, "").slice(0, 16)}`;
export const passCookieValue = (linkId: string, passcodeHash: string) => hmac(`${linkId}:${passcodeHash}`, "review-pass");
export const passCookieValid = (value: string | undefined, linkId: string, passcodeHash: string) =>
  Boolean(value) && safeEqual(value!, passCookieValue(linkId, passcodeHash));
