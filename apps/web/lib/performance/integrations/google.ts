import "server-only";
/**
 * Google Ads API v18 (reporting through GAQL searchStream).
 * Google has no read-only OAuth scope for Ads; Atelier only ever calls the reporting endpoints.
 * Docs: developers.google.com/google-ads/api/docs/reporting/overview
 */
import { env } from "../../env";
import type { NormalizedRow } from "../detect";
import { httpJson, num, numOrNull, type Adapter, type ExternalAccount } from "./types";

const API = "https://googleads.googleapis.com/v18";

export interface GoogleAdsResult {
  adGroupAd?: { ad?: { id?: string; name?: string } };
  campaign?: { name?: string };
  adGroup?: { name?: string };
  customer?: { currencyCode?: string; descriptiveName?: string };
  segments?: { date?: string };
  metrics?: { costMicros?: string; impressions?: string; clicks?: string; conversions?: number; conversionsValue?: number };
}

export function mapGoogleAdsResults(batches: { results?: GoogleAdsResult[] }[], accountName: string | null): NormalizedRow[] {
  return batches.flatMap((b) => b.results ?? []).flatMap((r) => {
    const key = r.adGroupAd?.ad?.id ?? "";
    const day = r.segments?.date ?? "";
    if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
    const m = r.metrics ?? {};
    return [{
      day, key, name: r.adGroupAd?.ad?.name || `Ad ${key}`, campaign: r.campaign?.name ?? null, adset: r.adGroup?.name ?? null, account: accountName,
      file_name: null, audience: "", spend: num(m.costMicros) / 1_000_000, impressions: Math.round(num(m.impressions)), clicks: Math.round(num(m.clicks)),
      conversions: num(m.conversions), revenue: numOrNull(m.conversionsValue), new_customers: null, frequency: null, currency: r.customer?.currencyCode ?? null,
    }];
  });
}

const QUERY = (from: string, to: string) =>
  `SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, campaign.name, ad_group.name, customer.currency_code, segments.date, ` +
  `metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value ` +
  `FROM ad_group_ad WHERE segments.date BETWEEN '${from}' AND '${to}'`;

const headers = (token: string, customerId?: string) => ({
  Authorization: `Bearer ${token}`,
  "developer-token": env().GOOGLE_ADS_DEVELOPER_TOKEN ?? "",
  "Content-Type": "application/json",
  ...(customerId ? { "login-customer-id": customerId } : {}),
});

export const google: Adapter = {
  platform: "google",
  label: "Google Ads",
  envKeys: ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_CLIENT_ID", "GOOGLE_ADS_CLIENT_SECRET"],
  configured: () => Boolean(env().GOOGLE_ADS_DEVELOPER_TOKEN && env().GOOGLE_ADS_CLIENT_ID && env().GOOGLE_ADS_CLIENT_SECRET),
  access: "Access to your Google Ads accounts. Google offers no read-only permission; Atelier only reads reports and never creates, edits or spends.",
  authUrl: ({ redirectUri, state }) =>
    `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: env().GOOGLE_ADS_CLIENT_ID ?? "", redirect_uri: redirectUri, response_type: "code", scope: "https://www.googleapis.com/auth/adwords", access_type: "offline", prompt: "consent", state })}`,
  async exchangeCode(code, { redirectUri }) {
    const r = await httpJson<{ access_token: string; refresh_token?: string; expires_in?: number }>("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: env().GOOGLE_ADS_CLIENT_ID ?? "", client_secret: env().GOOGLE_ADS_CLIENT_SECRET ?? "", redirect_uri: redirectUri, grant_type: "authorization_code" }),
    });
    return { access_token: r.access_token, refresh_token: r.refresh_token ?? null, expires_in: r.expires_in ?? null, scopes: ["adwords"] };
  },
  async listAccounts(token) {
    const r = await httpJson<{ resourceNames?: string[] }>(`${API}/customers:listAccessibleCustomers`, { headers: headers(token) });
    return (r.resourceNames ?? []).map((n): ExternalAccount => {
      const id = n.replace(/^customers\//, "");
      return { id, name: `Google Ads ${id}`, currency: null };
    });
  },
  async fetchRows(token, account, range) {
    if (!/^\d+$/.test(account.id)) return [];
    const r = await httpJson<{ results?: GoogleAdsResult[] }[]>(`${API}/customers/${account.id}/googleAds:searchStream`, {
      method: "POST", headers: headers(token, account.id), body: JSON.stringify({ query: QUERY(range.from, range.to) }), timeoutMs: 60_000,
    });
    return mapGoogleAdsResults(Array.isArray(r) ? r : [], account.name);
  },
};

/** Access tokens last an hour; the stored refresh token gets a new one. */
export async function refreshGoogleToken(refreshToken: string): Promise<{ access_token: string; expires_in: number | null }> {
  const r = await httpJson<{ access_token: string; expires_in?: number }>("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: refreshToken, client_id: env().GOOGLE_ADS_CLIENT_ID ?? "", client_secret: env().GOOGLE_ADS_CLIENT_SECRET ?? "", grant_type: "refresh_token" }),
  });
  return { access_token: r.access_token, expires_in: r.expires_in ?? null };
}
