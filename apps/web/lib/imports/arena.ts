import "server-only";
import { cookies } from "next/headers";
import { z } from "zod";
import { env } from "../env";
import { hmac, randomToken, safeEqual, seal, unseal } from "../crypto";
import { HttpError } from "../http";

/**
 * Are.na official OAuth2 API. The access token is kept only in a sealed,
 * httpOnly, 1-hour cookie for the duration of the import — never in the
 * database — and only channels owned by the signed-in Are.na user are listed.
 */
export const ARENA_AUTHORIZE = "https://dev.are.na/oauth/authorize";
export const ARENA_TOKEN = "https://dev.are.na/oauth/token";
export const ARENA_API = "https://api.are.na/v2";
const TOKEN_COOKIE = "atelier_arena";
const STATE_COOKIE = "atelier_arena_state";

export function arenaConfigured(): boolean {
  const e = env();
  return Boolean(e.ARENA_CLIENT_ID && e.ARENA_CLIENT_SECRET);
}

export function arenaRedirectUri(): string {
  return `${env().APP_URL}/api/import/arena/callback`;
}

export async function arenaAuthorizeUrl(workspaceSlug: string): Promise<string> {
  if (!arenaConfigured()) throw new HttpError(501, "not_configured", "Are.na import is not configured (ARENA_CLIENT_ID/SECRET)");
  const nonce = randomToken(16);
  const state = `${nonce}.${workspaceSlug}`;
  (await cookies()).set(STATE_COOKIE, `${state}.${hmac(state, "arena-state")}`, { httpOnly: true, sameSite: "lax", secure: env().NODE_ENV === "production", maxAge: 600, path: "/" });
  const u = new URL(ARENA_AUTHORIZE);
  u.searchParams.set("client_id", env().ARENA_CLIENT_ID!);
  u.searchParams.set("redirect_uri", arenaRedirectUri());
  u.searchParams.set("response_type", "code");
  u.searchParams.set("state", state);
  return u.toString();
}

/** Validate state, exchange the code, keep the token sealed in a short-lived cookie. Returns the workspace slug. */
export async function arenaHandleCallback(code: string, state: string): Promise<string> {
  const jar = await cookies();
  const stored = jar.get(STATE_COOKIE)?.value ?? "";
  jar.delete(STATE_COOKIE);
  const lastDot = stored.lastIndexOf(".");
  const storedState = stored.slice(0, lastDot);
  if (!storedState || !safeEqual(stored.slice(lastDot + 1), hmac(storedState, "arena-state")) || !safeEqual(storedState, state)) {
    throw new HttpError(400, "bad_state", "Are.na sign-in expired, please try again");
  }
  const res = await fetch(ARENA_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env().ARENA_CLIENT_ID!,
      client_secret: env().ARENA_CLIENT_SECRET!,
      code,
      grant_type: "authorization_code",
      redirect_uri: arenaRedirectUri(),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new HttpError(502, "arena_error", `Are.na token exchange failed (${res.status})`);
  const { access_token } = z.object({ access_token: z.string().min(1) }).parse(await res.json());
  jar.set(TOKEN_COOKIE, seal(access_token, "arena"), { httpOnly: true, sameSite: "lax", secure: env().NODE_ENV === "production", maxAge: 3600, path: "/api/import/arena" });
  return state.slice(state.indexOf(".") + 1);
}

export async function arenaToken(): Promise<string> {
  const v = (await cookies()).get(TOKEN_COOKIE)?.value;
  const t = v ? unseal(v, "arena") : null;
  if (!t) throw new HttpError(401, "arena_auth", "Connect Are.na first");
  return t;
}

async function arenaGet<T>(path: string, token: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> {
  const res = await fetch(`${ARENA_API}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  if (res.status === 401) throw new HttpError(401, "arena_auth", "Are.na session expired — connect again");
  if (!res.ok) throw new HttpError(502, "arena_error", `Are.na API error (${res.status})`);
  return schema.parse(await res.json());
}

const channelSchema = z.object({ id: z.number(), slug: z.string(), title: z.string(), length: z.number().optional(), user_id: z.number().optional(), status: z.string().optional() });

export async function arenaOwnChannels(token: string) {
  const me = await arenaGet("/me", token, z.object({ id: z.number(), username: z.string().optional() }));
  const out: z.infer<typeof channelSchema>[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await arenaGet(`/users/${me.id}/channels?per=100&page=${page}`, token, z.object({ channels: z.array(channelSchema) }));
    out.push(...r.channels.filter((c) => c.user_id === undefined || c.user_id === me.id));
    if (r.channels.length < 100) break;
  }
  return { me, channels: out };
}

const blockSchema = z.object({
  id: z.number(),
  class: z.string(),
  title: z.string().nullish(),
  image: z.object({ original: z.object({ url: z.string().url() }).partial().nullish(), large: z.object({ url: z.string().url() }).partial().nullish() }).nullish(),
  source: z.object({ url: z.string().nullish() }).nullish(),
});

export async function arenaChannelImages(token: string, slug: string, ownerId: number) {
  const meta = await arenaGet(`/channels/${encodeURIComponent(slug)}/thumb`, token, channelSchema.passthrough());
  if (meta.user_id !== undefined && meta.user_id !== ownerId) throw new HttpError(403, "not_owner", "You can only import your own Are.na channels");
  const blocks: z.infer<typeof blockSchema>[] = [];
  for (let page = 1; page <= 20; page++) {
    const r = await arenaGet(`/channels/${encodeURIComponent(slug)}/contents?per=100&page=${page}`, token, z.object({ contents: z.array(blockSchema.passthrough()) }));
    blocks.push(...r.contents.filter((b) => b.class === "Image"));
    if (r.contents.length < 100) break;
  }
  return blocks.slice(0, 500).map((b) => ({
    id: b.id,
    title: b.title ?? null,
    imageUrl: b.image?.original?.url ?? b.image?.large?.url ?? null,
    sourceUrl: b.source?.url ?? null,
    blockUrl: `https://www.are.na/block/${b.id}`,
  }));
}
