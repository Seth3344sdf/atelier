/**
 * One shape for the four platform integrations. Each adapter is OAuth plus two reads (accounts,
 * daily results) and a pure mapping from the platform's documented response to NormalizedRow,
 * which is what the CSV importer produces too, so both paths share storage, matching and metrics.
 */
import type { NormalizedRow } from "../detect";

export type IntegrationPlatform = "meta" | "tiktok" | "google" | "shopify";

export interface TokenSet {
  access_token: string;
  refresh_token?: string | null;
  expires_in?: number | null;
  scopes: string[];
}
export interface ExternalAccount {
  id: string;
  name: string;
  currency: string | null;
}
export interface AuthContext {
  redirectUri: string;
  state: string;
  /** Shopify only: the shop's myshopify.com domain. */
  shop?: string;
  /** Ask for permission to create campaigns too (needed only for launching a test plan). */
  manage?: boolean;
}
export interface Adapter {
  platform: IntegrationPlatform;
  label: string;
  /** Names of the env vars that switch it on (shown on the "Not configured" card). */
  envKeys: string[];
  configured(): boolean;
  /** What the person is asked to allow, in plain words. */
  access: string;
  authUrl(ctx: AuthContext): string;
  exchangeCode(code: string, ctx: AuthContext): Promise<TokenSet>;
  listAccounts(token: string, ctx: { shop?: string | null }): Promise<ExternalAccount[]>;
  fetchRows(token: string, account: ExternalAccount, range: { from: string; to: string }, ctx: { shop?: string | null }): Promise<NormalizedRow[]>;
}

export class IntegrationError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

/** JSON over HTTPS with a timeout; throws IntegrationError with the platform's message, never the token. */
export async function httpJson<T>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), init.timeoutMs ?? 30_000);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal, redirect: "error" });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const b = body as { error?: { message?: string } | string; message?: string; error_description?: string } | null;
      const msg = (typeof b?.error === "object" ? b.error?.message : b?.error) ?? b?.error_description ?? b?.message ?? `HTTP ${res.status}`;
      throw new IntegrationError(String(msg).slice(0, 300), res.status);
    }
    return body as T;
  } catch (e) {
    if (e instanceof IntegrationError) throw e;
    throw new IntegrationError(e instanceof Error && e.name === "AbortError" ? "The platform did not answer in time" : "Could not reach the platform");
  } finally {
    clearTimeout(timer);
  }
}

export const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
export const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};
