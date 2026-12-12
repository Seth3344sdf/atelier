import "server-only";
/**
 * TikTok Business API v1.3 (reporting only).
 * Docs: business-api.tiktok.com/portal/docs (Reporting > Basic reports, data level AUCTION_AD).
 */
import { env } from "../../env";
import type { NormalizedRow } from "../detect";
import { httpJson, IntegrationError, num, numOrNull, type Adapter, type ExternalAccount } from "./types";

const API = "https://business-api.tiktok.com/open_api/v1.3";

export interface TikTokReportRow {
  dimensions: { ad_id?: string | number; stat_time_day?: string };
  metrics: Record<string, string | number | undefined>;
}
interface Envelope<T> { code: number; message?: string; data: T }

function unwrap<T>(r: Envelope<T>): T {
  if (r.code !== 0) throw new IntegrationError(r.message ?? `TikTok error ${r.code}`);
  return r.data;
}

export function mapTikTokReport(list: TikTokReportRow[], accountName: string | null): NormalizedRow[] {
  return list.flatMap((r) => {
    const key = r.dimensions.ad_id !== undefined ? String(r.dimensions.ad_id) : "";
    const day = (r.dimensions.stat_time_day ?? "").slice(0, 10);
    if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
    const m = r.metrics;
    const purchases = numOrNull(m.complete_payment);
    return [{
      day, key, name: String(m.ad_name ?? key), campaign: m.campaign_name ? String(m.campaign_name) : null, adset: m.adgroup_name ? String(m.adgroup_name) : null,
      account: accountName, file_name: null, audience: "", spend: num(m.spend), impressions: Math.round(num(m.impressions)), clicks: Math.round(num(m.clicks)),
      conversions: purchases ?? num(m.conversion), revenue: numOrNull(m.total_complete_payment_value ?? m.complete_payment_value),
      new_customers: null, frequency: numOrNull(m.frequency), currency: m.currency ? String(m.currency) : null,
    }];
  });
}

export const tiktok: Adapter = {
  platform: "tiktok",
  label: "TikTok Ads",
  envKeys: ["TIKTOK_APP_ID", "TIKTOK_APP_SECRET"],
  configured: () => Boolean(env().TIKTOK_APP_ID && env().TIKTOK_APP_SECRET),
  access: "Read-only access to reporting for your advertiser accounts. Atelier cannot create, edit or spend.",
  authUrl: ({ redirectUri, state }) => `https://business-api.tiktok.com/portal/auth?${new URLSearchParams({ app_id: env().TIKTOK_APP_ID ?? "", state, redirect_uri: redirectUri })}`,
  async exchangeCode(code) {
    const d = unwrap(await httpJson<Envelope<{ access_token: string; scope?: number[] }>>(`${API}/oauth2/access_token/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: env().TIKTOK_APP_ID, secret: env().TIKTOK_APP_SECRET, auth_code: code }),
    }));
    return { access_token: d.access_token, scopes: ["reporting"] };
  },
  async listAccounts(token) {
    const d = unwrap(await httpJson<Envelope<{ list: { advertiser_id: string | number; advertiser_name?: string }[] }>>(
      `${API}/oauth2/advertiser/get/?${new URLSearchParams({ app_id: env().TIKTOK_APP_ID ?? "", secret: env().TIKTOK_APP_SECRET ?? "" })}`, { headers: { "Access-Token": token } }));
    return (d.list ?? []).map((a): ExternalAccount => ({ id: String(a.advertiser_id), name: a.advertiser_name ?? `Advertiser ${a.advertiser_id}`, currency: null }));
  },
  async fetchRows(token, account, range) {
    const out: TikTokReportRow[] = [];
    for (let page = 1; page <= 40; page++) {
      const d = unwrap(await httpJson<Envelope<{ list: TikTokReportRow[]; page_info?: { total_page?: number } }>>(
        `${API}/report/integrated/get/?${new URLSearchParams({
          advertiser_id: account.id, report_type: "BASIC", data_level: "AUCTION_AD", dimensions: JSON.stringify(["ad_id", "stat_time_day"]),
          metrics: JSON.stringify(["ad_name", "campaign_name", "adgroup_name", "spend", "impressions", "clicks", "conversion", "complete_payment", "total_complete_payment_value", "frequency", "currency"]),
          start_date: range.from, end_date: range.to, page: String(page), page_size: "1000",
        })}`, { headers: { "Access-Token": token } }));
      out.push(...(d.list ?? []));
      if (page >= (d.page_info?.total_page ?? 1)) break;
    }
    return mapTikTokReport(out, account.name);
  },
};
