import "server-only";
import { NextResponse } from "next/server";
import { serviceDb } from "./db";
import { hashToken, randomToken } from "./crypto";

/** CORS for the extension: bearer-token auth only (no cookies), so echoing chrome-extension:// origins is safe. */
export function withExtensionCors(res: Response, req: Request): Response {
  const origin = req.headers.get("origin") ?? "";
  if (/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) {
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Vary", "Origin");
    res.headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.headers.set("Access-Control-Max-Age", "600");
  }
  return res;
}

export function preflight(req: Request): Response {
  return withExtensionCors(new NextResponse(null, { status: 204 }), req);
}

/** Mint a scoped extension token. Only the sha256 hash is stored; the raw token is shown once. */
export async function issueExtensionToken(userId: string, label: string): Promise<{ id: string; token: string }> {
  const token = `atx_${randomToken(32)}`;
  const [row] = await serviceDb()<{ id: string }[]>`
    insert into extension_tokens (user_id, token_hash, scopes, label) values (${userId}, ${hashToken(token)}, ${["save", "read"]}, ${label.slice(0, 80)})
    returning id`;
  return { id: row!.id, token };
}
