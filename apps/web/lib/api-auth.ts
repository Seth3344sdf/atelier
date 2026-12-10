import "server-only";
import { getSessionUser, type SessionUser } from "./auth/session";
import { serviceDb } from "./db";
import { hashToken } from "./crypto";
import { forbidden, unauthorized } from "./http";

/** Session-authenticated API caller. */
export async function apiUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) throw unauthorized();
  if (user.suspended) throw forbidden("Account suspended");
  return user;
}

/**
 * Extension caller: `Authorization: Bearer atx_...`. Tokens are stored hashed
 * and scoped (save/read); revoked tokens are rejected.
 */
export async function extensionUser(req: Request, scope: "save" | "read"): Promise<SessionUser> {
  const header = req.headers.get("authorization") ?? "";
  const m = /^Bearer (atx_[A-Za-z0-9_-]{20,})$/.exec(header);
  if (!m) throw unauthorized();
  const sql = serviceDb();
  const [row] = await sql<{ id: string; user_id: string; scopes: string[]; email: string | null; is_admin: boolean; suspended_at: Date | null }[]>`
    select t.id, t.user_id, t.scopes, p.email, p.is_admin, p.suspended_at
    from extension_tokens t join profiles p on p.id = t.user_id
    where t.token_hash = ${hashToken(m[1]!)} and t.revoked_at is null`;
  if (!row) throw unauthorized();
  if (!row.scopes.includes(scope)) throw forbidden("Token scope does not allow this action");
  if (row.suspended_at) throw forbidden("Account suspended");
  await sql`update extension_tokens set last_used_at = now() where id = ${row.id}`;
  return { id: row.user_id, email: row.email ?? "", isAdmin: row.is_admin, suspended: false };
}
