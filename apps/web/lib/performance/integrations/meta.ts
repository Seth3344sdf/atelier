import "server-only";
/**
 * Meta Marketing API (Graph API v21.0). Read-only by default: scope `ads_read`.
 * `ads_management` is requested only when the person asks to launch test plans from Atelier.
 * Docs: developers.facebook.com/docs/marketing-api/insights
 */
import { env } from "../../env";
import type { NormalizedRow } from "../detect";
import { httpJson, num, numOrNull, type Adapter, type ExternalAccount } from "./types";

const GRAPH = "https://graph.facebook.com/v21.0";

export interface MetaInsight {
  ad_id?: string;
  ad_name?: string;
  campaign_name?: string;
  adset_name?: string;
  date_start: string;
  date_stop?: string;
  spend?: string;
  impressions?: string;
  inline_link_clicks?: string;
  clicks?: string;
  frequency?: string;
  account_currency?: string;
  actions?: { action_type: string; value: string }[];
  action_values?: { action_type: string; value: string }[];
}

/** Purchases are reported under several action types; take the first present so they are not counted twice. */
const PURCHASE = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];
function action(list: MetaInsight["actions"], types: string[]): number | null {
  for (const t of types) {
    const hit = list?.find((a) => a.action_type === t);
    if (hit) return numOrNull(hit.value);
  }
  return null;
}

export function mapMetaInsights(data: MetaInsight[], accountName: string | null): NormalizedRow[] {
  return data.flatMap((r) => {
    const key = r.ad_id ?? "";
    if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(r.date_start)) return [];
    return [{
      day: r.date_start, key, name: r.ad_name ?? key, campaign: r.campaign_name ?? null, adset: r.adset_name ?? null, account: accountName,
      file_name: null, audience: "", spend: num(r.spend), impressions: Math.round(num(r.impressions)),
      // Link clicks are what Ads Manager calls CTR (link); fall back to all clicks.
      clicks: Math.round(r.inline_link_clicks !== undefined ? num(r.inline_link_clicks) : num(r.clicks)),
      conversions: action(r.actions, PURCHASE) ?? 0,
      revenue: action(r.action_values, PURCHASE),
      new_customers: null, frequency: numOrNull(r.frequency), currency: r.account_currency ?? null,
    }];
  });
}

export function mapMetaAccounts(data: { account_id: string; name?: string; currency?: string }[]): ExternalAccount[] {
  return data.map((a) => ({ id: a.account_id, name: a.name ?? `Ad account ${a.account_id}`, currency: a.currency ?? null }));
}

export const meta: Adapter = {
  platform: "meta",
  label: "Meta Ads",
  envKeys: ["META_APP_ID", "META_APP_SECRET"],
  configured: () => Boolean(env().META_APP_ID && env().META_APP_SECRET),
  access: "Read-only access to your ad accounts' results (ads_read). Atelier cannot create, edit or spend.",
  authUrl: ({ redirectUri, state, manage }) =>
    `https://www.facebook.com/v21.0/dialog/oauth?${new URLSearchParams({ client_id: env().META_APP_ID ?? "", redirect_uri: redirectUri, state, response_type: "code", scope: manage ? "ads_read,ads_management" : "ads_read" })}`,
  async exchangeCode(code, { redirectUri, manage }) {
    const r = await httpJson<{ access_token: string; expires_in?: number }>(
      `${GRAPH}/oauth/access_token?${new URLSearchParams({ client_id: env().META_APP_ID ?? "", client_secret: env().META_APP_SECRET ?? "", redirect_uri: redirectUri, code })}`);
    // Trade the short-lived token for a long-lived one (about 60 days).
    const long = await httpJson<{ access_token: string; expires_in?: number }>(
      `${GRAPH}/oauth/access_token?${new URLSearchParams({ grant_type: "fb_exchange_token", client_id: env().META_APP_ID ?? "", client_secret: env().META_APP_SECRET ?? "", fb_exchange_token: r.access_token })}`).catch(() => r);
    return { access_token: long.access_token, expires_in: long.expires_in ?? null, scopes: manage ? ["ads_read", "ads_management"] : ["ads_read"] };
  },
  async listAccounts(token) {
    const r = await httpJson<{ data: { account_id: string; name?: string; currency?: string }[] }>(`${GRAPH}/me/adaccounts?fields=account_id,name,currency&limit=100`, { headers: { Authorization: `Bearer ${token}` } });
    return mapMetaAccounts(r.data ?? []);
  },
  async fetchRows(token, account, range) {
    const out: MetaInsight[] = [];
    let url: string | null = `${GRAPH}/act_${encodeURIComponent(account.id)}/insights?${new URLSearchParams({
      level: "ad", time_increment: "1", limit: "500",
      fields: "ad_id,ad_name,campaign_name,adset_name,spend,impressions,inline_link_clicks,clicks,frequency,actions,action_values,account_currency",
      time_range: JSON.stringify({ since: range.from, until: range.to }),
    })}`;
    for (let page = 0; url && page < 40; page++) {
      const r: { data: MetaInsight[]; paging?: { next?: string } } = await httpJson(url, { headers: { Authorization: `Bearer ${token}` } });
      out.push(...(r.data ?? []));
      const next = r.paging?.next ?? null;
      url = next && next.startsWith(`${GRAPH}/`) ? next : null;
    }
    return mapMetaInsights(out, account.name);
  },
};

/** A paused campaign with a hard lifetime spending limit. Ad sets and ads are finished in Ads Manager. */
export async function createPausedMetaCampaign(token: string, accountId: string, plan: { name: string; total_cap: number }): Promise<{ campaign_id: string }> {
  const r = await httpJson<{ id: string }>(`${GRAPH}/act_${encodeURIComponent(accountId)}/campaigns`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: plan.name, objective: "OUTCOME_TRAFFIC", status: "PAUSED", special_ad_categories: [], spend_cap: Math.round(plan.total_cap * 100) }),
  });
  return { campaign_id: r.id };
}
