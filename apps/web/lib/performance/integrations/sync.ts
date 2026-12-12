import "server-only";
/**
 * Connections: OAuth state, sealed token storage, sync, and the (gated) launch call.
 * Tokens are sealed with AES-256-GCM (lib/crypto.ts) before they reach the database and are
 * only ever opened here, on the server.
 */
import { seal, unseal } from "../../crypto";
import { asUser, serviceDb } from "../../db";
import { env } from "../../env";
import { badRequest, HttpError } from "../../http";
import { ingestImage, IngestError } from "../../assets";
import { fetchImage } from "../../fetch-remote";
import { storeRows } from "../repo";
import type { Plan } from "../testplan";
import { meta, createPausedMetaCampaign } from "./meta";
import { tiktok } from "./tiktok";
import { google, refreshGoogleToken } from "./google";
import { shopify, listProductImages, normaliseShop } from "./shopify";
import { IntegrationError, type Adapter, type ExternalAccount, type IntegrationPlatform } from "./types";

export const ADAPTERS: Record<IntegrationPlatform, Adapter> = { meta, tiktok, google, shopify };
export const INTEGRATION_PLATFORMS = ["meta", "tiktok", "google", "shopify"] as const;
export const isIntegrationPlatform = (v: string): v is IntegrationPlatform => (INTEGRATION_PLATFORMS as readonly string[]).includes(v);

const TOKEN_PURPOSE = "ad-connection-token";
const STATE_PURPOSE = "ad-oauth-state";
export const SYNC_DAYS = 30;
export const STALE_HOURS = 24;

export const redirectUri = (platform: IntegrationPlatform) => `${env().APP_URL}/api/performance/integrations/${platform}/callback`;

export interface OAuthState {
  workspaceId: string;
  workspaceSlug: string;
  userId: string;
  platform: IntegrationPlatform;
  shop?: string;
  manage?: boolean;
  exp: number;
}
export const sealState = (s: Omit<OAuthState, "exp">) => seal(JSON.stringify({ ...s, exp: Date.now() + 15 * 60_000 }), STATE_PURPOSE);
export function openState(sealed: string, platform: IntegrationPlatform, userId: string): OAuthState | null {
  const raw = unseal(sealed, STATE_PURPOSE);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as OAuthState;
    return s.platform === platform && s.userId === userId && s.exp > Date.now() ? s : null;
  } catch {
    return null;
  }
}

export interface ConnectionView {
  platform: IntegrationPlatform;
  label: string;
  configured: boolean;
  env_keys: string[];
  access: string;
  connection: { status: string; accounts: ExternalAccount[]; shop_domain: string | null; last_synced_at: Date | null; last_error: string | null; stale: boolean; can_launch: boolean } | null;
}

export async function listIntegrations(userId: string, workspaceId: string): Promise<ConnectionView[]> {
  const rows = await asUser(userId, (tx) => tx<{ platform: IntegrationPlatform; status: string; external_accounts: ExternalAccount[]; shop_domain: string | null; last_synced_at: Date | null; last_error: string | null; scopes: string[] }[]>`
    select platform, status, external_accounts, shop_domain, last_synced_at, last_error, scopes from ad_connections where workspace_id = ${workspaceId}`);
  return INTEGRATION_PLATFORMS.map((p) => {
    const a = ADAPTERS[p];
    const c = rows.find((r) => r.platform === p);
    return {
      platform: p, label: a.label, configured: a.configured(), env_keys: a.envKeys, access: a.access,
      connection: c ? {
        status: c.status, accounts: c.external_accounts, shop_domain: c.shop_domain, last_synced_at: c.last_synced_at, last_error: c.last_error,
        stale: !c.last_synced_at || Date.now() - new Date(c.last_synced_at).getTime() > STALE_HOURS * 3_600_000,
        can_launch: p === "meta" && c.scopes.includes("ads_management"),
      } : null,
    };
  });
}

/** Where to send the person to grant access. Throws 503 when the platform's keys are not set. */
export function connectUrl(opts: { platform: IntegrationPlatform; workspaceId: string; workspaceSlug: string; userId: string; shop?: string | null; manage?: boolean }): string {
  const a = ADAPTERS[opts.platform];
  if (!a.configured()) throw new HttpError(503, "not_configured", `${a.label} is not configured on this server. Import a CSV export instead.`);
  let shop: string | undefined;
  if (opts.platform === "shopify") {
    shop = normaliseShop(opts.shop ?? "") ?? undefined;
    if (!shop) throw badRequest("Enter your shop's address, for example my-shop.myshopify.com");
  }
  const state = sealState({ workspaceId: opts.workspaceId, workspaceSlug: opts.workspaceSlug, userId: opts.userId, platform: opts.platform, shop, manage: opts.manage });
  return a.authUrl({ redirectUri: redirectUri(opts.platform), state, shop, manage: opts.manage });
}

/** OAuth callback: exchange the code, read the accounts, store the sealed tokens. */
export async function completeConnection(state: OAuthState, code: string): Promise<void> {
  const a = ADAPTERS[state.platform];
  const ctx = { redirectUri: redirectUri(state.platform), state: "", shop: state.shop, manage: state.manage };
  const tokens = await a.exchangeCode(code, ctx);
  const accounts = (await a.listAccounts(tokens.access_token, { shop: state.shop })).slice(0, 25);
  const sql = serviceDb();
  await sql`
    insert into ad_connections (workspace_id, platform, status, access_token_sealed, refresh_token_sealed, token_expires_at, scopes, external_accounts, shop_domain, connected_by, last_error)
    values (${state.workspaceId}, ${state.platform}, 'connected', ${seal(tokens.access_token, TOKEN_PURPOSE)}, ${tokens.refresh_token ? seal(tokens.refresh_token, TOKEN_PURPOSE) : null},
      ${tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : null}, ${tokens.scopes}, ${sql.json(accounts as never)}, ${state.shop ?? null}, ${state.userId}, null)
    on conflict (workspace_id, platform) do update set status = 'connected', access_token_sealed = excluded.access_token_sealed,
      refresh_token_sealed = coalesce(excluded.refresh_token_sealed, ad_connections.refresh_token_sealed), token_expires_at = excluded.token_expires_at,
      scopes = excluded.scopes, external_accounts = excluded.external_accounts, shop_domain = excluded.shop_domain, connected_by = excluded.connected_by, last_error = null`;
}

export interface OpenConnection {
  id: string;
  workspaceId: string;
  platform: IntegrationPlatform;
  token: string;
  scopes: string[];
  accounts: ExternalAccount[];
  shop: string | null;
}

/** The connection with its token opened, refreshing Google's hourly token when needed. Server only. */
export async function connectionFor(workspaceId: string, platform: string): Promise<OpenConnection | null> {
  if (!isIntegrationPlatform(platform)) return null;
  const sql = serviceDb();
  const [c] = await sql<{ id: string; access_token_sealed: string | null; refresh_token_sealed: string | null; token_expires_at: Date | null; scopes: string[]; external_accounts: ExternalAccount[]; shop_domain: string | null }[]>`
    select id, access_token_sealed, refresh_token_sealed, token_expires_at, scopes, external_accounts, shop_domain
    from ad_connections where workspace_id = ${workspaceId} and platform = ${platform} and status <> 'revoked'`;
  if (!c?.access_token_sealed) return null;
  let token = unseal(c.access_token_sealed, TOKEN_PURPOSE);
  if (!token) return null;
  const expiring = c.token_expires_at && new Date(c.token_expires_at).getTime() < Date.now() + 60_000;
  if (platform === "google" && expiring && c.refresh_token_sealed) {
    const refresh = unseal(c.refresh_token_sealed, TOKEN_PURPOSE);
    if (refresh) {
      const r = await refreshGoogleToken(refresh);
      token = r.access_token;
      await sql`update ad_connections set access_token_sealed = ${seal(token, TOKEN_PURPOSE)}, token_expires_at = ${r.expires_in ? new Date(Date.now() + r.expires_in * 1000) : null} where id = ${c.id}`;
    }
  }
  return { id: c.id, workspaceId, platform, token, scopes: c.scopes, accounts: c.external_accounts, shop: c.shop_domain };
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Pull the last 30 days of daily, ad-level results for every connected account and store them like an import. */
export async function syncConnection(workspaceId: string, platform: IntegrationPlatform, userId: string | null): Promise<{ rows: number; creatives: number; linked: number }> {
  const conn = await connectionFor(workspaceId, platform);
  if (!conn) throw new HttpError(409, "not_connected", "Not connected");
  const a = ADAPTERS[platform];
  const range = { from: isoDay(new Date(Date.now() - SYNC_DAYS * 86_400_000)), to: isoDay(new Date()) };
  const sql = serviceDb();
  try {
    let rows = 0, creatives = 0, linked = 0;
    for (const account of conn.accounts.slice(0, 10)) {
      const data = await a.fetchRows(conn.token, account, range, { shop: conn.shop });
      if (data.length === 0) continue;
      const r = await storeRows({ workspaceId, userId, platform, source: "api", fileName: null, rows: data, skipped: 0, totalRows: data.length, mapping: {}, defaultAccount: { externalId: account.id, name: account.name } });
      rows += r.rows_imported;
      creatives += r.creatives;
      linked += r.linked;
    }
    await sql`update ad_connections set last_synced_at = now(), last_error = null, status = 'connected' where id = ${conn.id}`;
    return { rows, creatives, linked };
  } catch (e) {
    const msg = e instanceof IntegrationError ? e.message : "Sync failed";
    await sql`update ad_connections set last_error = ${msg}, status = 'error' where id = ${conn.id}`;
    if (e instanceof IntegrationError) throw new HttpError(502, "platform_error", msg);
    throw e;
  }
}

/** Connections not synced in the last 24 hours, for a daily job. */
export async function syncDueConnections(): Promise<number> {
  const due = await serviceDb()<{ workspace_id: string; platform: IntegrationPlatform }[]>`
    select workspace_id, platform from ad_connections where status = 'connected' and (last_synced_at is null or last_synced_at < now() - interval '24 hours') limit 200`;
  let n = 0;
  for (const d of due) {
    if (!ADAPTERS[d.platform].configured()) continue;
    await syncConnection(d.workspace_id, d.platform, null).then(() => n++, () => undefined);
  }
  return n;
}

export async function disconnect(workspaceId: string, platform: IntegrationPlatform): Promise<void> {
  await serviceDb()`delete from ad_connections where workspace_id = ${workspaceId} and platform = ${platform}`;
}

/**
 * Called only after launchPlan() has checked the caps and the typed confirmation.
 * Meta: creates a PAUSED campaign whose lifetime spending limit is the plan's total cap, so the
 * platform itself enforces the ceiling; ad sets and ads are finished in Ads Manager from the checklist.
 */
export async function launchOnPlatform(conn: OpenConnection, plan: Plan): Promise<{ platform: string; campaign_id: string; status: "paused" }> {
  if (conn.platform !== "meta") throw new HttpError(409, "launch_unavailable", "Launching from Atelier is only available for Meta. Export the plan and set it up by hand.");
  if (!conn.scopes.includes("ads_management")) throw new HttpError(409, "launch_not_allowed", "This connection is read-only. Reconnect Meta and allow managing ads, or export the plan.");
  const account = conn.accounts[0];
  if (!account) throw new HttpError(409, "not_connected", "No ad account on this connection");
  try {
    const r = await createPausedMetaCampaign(conn.token, account.id, plan);
    return { platform: "meta", campaign_id: r.campaign_id, status: "paused" };
  } catch (e) {
    throw new HttpError(502, "platform_error", e instanceof IntegrationError ? e.message : "Meta did not accept the campaign");
  }
}

export async function shopifyProductImages(workspaceId: string) {
  const conn = await connectionFor(workspaceId, "shopify");
  if (!conn?.shop) throw new HttpError(409, "not_connected", "Connect Shopify first");
  try {
    return await listProductImages(conn.token, conn.shop);
  } catch (e) {
    throw new HttpError(502, "platform_error", e instanceof IntegrationError ? e.message : "Shopify did not answer");
  }
}

/** Import picked product images as brand-owned product photos. Only URLs the shop itself lists are accepted. */
export async function importShopifyImages(userId: string, workspaceId: string, urls: string[]): Promise<{ imported: number; duplicates: number; failed: number }> {
  const listed = new Map((await shopifyProductImages(workspaceId)).map((i) => [i.src, i]));
  let imported = 0, duplicates = 0, failed = 0;
  for (const url of urls.slice(0, 50)) {
    const item = listed.get(url);
    if (!item) {
      failed++;
      continue;
    }
    try {
      const img = await fetchImage(url);
      const r = await ingestImage({
        workspaceId, userId, buffer: img.buffer, origin: "upload", license: "owned", isBrandOwned: true, isProductPhoto: true,
        sourceUrl: url, sourcePageUrl: item.product_url, sourceTitle: item.product, context: { alt: item.product },
      });
      if (r.duplicate) duplicates++;
      else imported++;
    } catch (e) {
      if (!(e instanceof IngestError)) console.warn("[shopify] image import failed:", e instanceof Error ? e.message : e);
      failed++;
    }
  }
  return { imported, duplicates, failed };
}
