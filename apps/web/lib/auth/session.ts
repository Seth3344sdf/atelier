import "server-only";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { serviceDb } from "../db";
import { env } from "../env";
import { supabaseServer } from "../supabase/server";

export const SESSION_COOKIE = "atelier_session";
const SESSION_TTL_DAYS = 30;

export interface SessionUser {
  id: string;
  email: string;
  isAdmin: boolean;
  suspended: boolean;
}

function key() {
  return new TextEncoder().encode(`session:${env().AUTH_SECRET}`);
}

export async function signSession(userId: string, email: string): Promise<string> {
  return new SignJWT({ email, role: "authenticated" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_DAYS}d`)
    .sign(key());
}

export async function verifySession(token: string): Promise<{ id: string; email: string } | null> {
  try {
    const { payload } = await jwtVerify(token, key(), { algorithms: ["HS256"] });
    if (!payload.sub || typeof payload.email !== "string") return null;
    return { id: payload.sub, email: payload.email };
  } catch {
    return null;
  }
}

export async function setSessionCookie(userId: string, email: string) {
  const token = await signSession(userId, email);
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env().APP_URL.startsWith("https"),
    path: "/",
    maxAge: SESSION_TTL_DAYS * 86400,
  });
}

async function loadProfile(id: string, email: string): Promise<SessionUser | null> {
  const sql = serviceDb();
  const [p] = await sql<{ is_admin: boolean; suspended_at: Date | null; email: string | null }[]>`
    select is_admin, suspended_at, email from profiles where id = ${id}`;
  if (!p) return null;
  const adminEmails = env()
    .ADMIN_EMAILS.split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  let isAdmin = p.is_admin;
  if (!isAdmin && adminEmails.includes(email.toLowerCase())) {
    await sql`update profiles set is_admin = true where id = ${id}`;
    isAdmin = true;
  }
  return { id, email: p.email ?? email, isAdmin, suspended: p.suspended_at !== null };
}

/** The signed-in user, or null. Cached per request. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  if (env().authMode === "supabase") {
    const supabase = await supabaseServer();
    const { data } = await supabase.auth.getUser();
    if (!data.user) return null;
    return loadProfile(data.user.id, data.user.email ?? "");
  }
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const s = await verifySession(token);
  return s ? loadProfile(s.id, s.email) : null;
});

export async function requireUser(next?: string): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
  if (user.suspended) redirect("/suspended");
  return user;
}

export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser("/admin");
  if (!user.isAdmin) redirect("/");
  return user;
}

export async function signOut() {
  if (env().authMode === "supabase") {
    const supabase = await supabaseServer();
    await supabase.auth.signOut();
  }
  const store = await cookies();
  store.delete(SESSION_COOKIE);
}
