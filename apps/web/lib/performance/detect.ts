/**
 * Recognise an ad export by its column names and turn its rows into one normalised shape (pure).
 *
 * Supported without any keys:
 *  - Meta Ads Manager ("Ad name", "Amount spent (USD)", "Link clicks", "Purchases", ...)
 *  - TikTok Ads Manager ("Ad name", "Cost", "Clicks (destination)", "Total purchase value", ...)
 *  - Google Ads ("Impr.", "Cost", "Conv. value", two title lines above the header, "Total:" rows)
 *  - Shopify: the orders export (one row per order line; attributed by "Discount Code") and the
 *    marketing / UTM sales report ("UTM content", "Orders", "Total sales", "New customers")
 *  - Generic (documented on the import page): date, ad_id, ad_name, campaign, ad_set, audience, file_name,
 *    spend, impressions, clicks, conversions, revenue, new_customers, frequency, currency
 *
 * Any column can be remapped by hand in the preview; the mapping travels with the import request.
 */
import { parseDay, parseNumber } from "./csv";

export const PLATFORMS = ["meta", "tiktok", "google", "shopify", "generic"] as const;
export type Platform = (typeof PLATFORMS)[number];
export const PLATFORM_LABEL: Record<Platform, string> = {
  meta: "Meta Ads",
  tiktok: "TikTok Ads",
  google: "Google Ads",
  shopify: "Shopify",
  generic: "Generic CSV",
};

export const FIELDS = [
  "date", "creative_id", "creative_name", "campaign", "adset", "account", "file_name", "audience",
  "spend", "impressions", "clicks", "conversions", "revenue", "new_customers", "frequency", "currency",
] as const;
export type Field = (typeof FIELDS)[number];
export const FIELD_LABEL: Record<Field, string> = {
  date: "Day",
  creative_id: "Ad ID",
  creative_name: "Ad name",
  campaign: "Campaign",
  adset: "Ad set / ad group",
  account: "Account",
  file_name: "Image or file name",
  audience: "Audience",
  spend: "Spend",
  impressions: "Impressions",
  clicks: "Clicks",
  conversions: "Conversions",
  revenue: "Revenue",
  new_customers: "New customers",
  frequency: "Frequency",
  currency: "Currency",
};
export type Mapping = Partial<Record<Field, string>>;

const norm = (h: string) => h.toLowerCase().replace(/\s+/g, " ").replace(/[“”"]/g, "").trim();

type Aliases = Partial<Record<Field, (string | RegExp)[]>>;

/** Header names per platform, most specific first. Strings match the normalised header exactly. */
const PROFILES: Record<Platform, { aliases: Aliases; signature: (string | RegExp)[] }> = {
  meta: {
    signature: ["ad name", /^amount spent/, "reporting starts", "ad set name", "link clicks"],
    aliases: {
      date: ["day", "date", "reporting starts"],
      creative_id: ["ad id"],
      creative_name: ["ad name"],
      campaign: ["campaign name"],
      adset: ["ad set name"],
      account: ["account name"],
      file_name: ["image name", "video name", "creative name", "image file name"],
      audience: ["audience", "age", "gender", "country", "region"],
      spend: [/^amount spent/],
      impressions: ["impressions"],
      clicks: ["link clicks", "clicks (all)", "outbound clicks"],
      conversions: ["purchases", "website purchases", "results", "leads"],
      revenue: ["purchases conversion value", "website purchases conversion value", "purchase conversion value"],
      new_customers: ["new customers", "new customer purchases"],
      frequency: ["frequency"],
      currency: ["currency"],
    },
  },
  tiktok: {
    signature: ["ad group name", "cost", /^clicks \(destination\)$/, /^total (purchase|complete payment) value/, "by day"],
    aliases: {
      date: ["by day", "date", "day", "stat time day"],
      creative_id: ["ad id"],
      creative_name: ["ad name"],
      campaign: ["campaign name"],
      adset: ["ad group name"],
      account: ["account name", "advertiser name"],
      file_name: ["video name", "image name", "creative name", "material name"],
      audience: ["audience", "age", "gender", "country/region"],
      spend: ["cost", "total cost", "spend"],
      impressions: ["impressions", "impression"],
      clicks: ["clicks (destination)", "clicks", "clicks (all)"],
      conversions: ["conversions", "total purchase", "complete payment", "results"],
      revenue: ["total purchase value", "total complete payment value", "purchase value"],
      new_customers: ["new customers"],
      frequency: ["frequency"],
      currency: ["currency"],
    },
  },
  google: {
    signature: ["impr.", "conv. value", "ad group", "currency code", "campaign"],
    aliases: {
      date: ["day", "date"],
      creative_id: ["ad id", "asset id"],
      creative_name: ["ad name", "ad", "asset", "headline", "final url"],
      campaign: ["campaign"],
      adset: ["ad group"],
      account: ["account", "account name"],
      file_name: ["image name", "asset name", "file name"],
      audience: ["audience", "audience segment"],
      spend: ["cost"],
      impressions: ["impr.", "impressions"],
      clicks: ["clicks"],
      conversions: ["conversions"],
      revenue: ["conv. value", "conversion value", "all conv. value"],
      new_customers: ["new customers", "new customer acquisitions"],
      frequency: ["avg. impr. freq. per user", "frequency"],
      currency: ["currency code", "currency"],
    },
  },
  shopify: {
    signature: ["utm content", "utm campaign", "discount code", "financial status", "total sales", "lineitem name"],
    aliases: {
      date: ["day", "date", "created at", "paid at"],
      creative_name: ["utm content", "discount code", "utm campaign"],
      campaign: ["utm campaign"],
      audience: ["utm term"],
      conversions: ["orders"],
      revenue: ["total sales", "total", "net sales"],
      new_customers: ["new customers", "first-time customers", "first time customers"],
      currency: ["currency"],
    },
  },
  generic: {
    signature: [],
    aliases: {
      date: ["date", "day"],
      creative_id: ["ad_id", "creative_id", "ad id", "id"],
      creative_name: ["ad_name", "creative_name", "creative", "ad name", "name", "ad"],
      campaign: ["campaign", "campaign_name", "campaign name"],
      adset: ["ad_set", "adset", "ad_group", "ad set", "ad group"],
      account: ["account", "account_name"],
      file_name: ["file_name", "filename", "file", "image", "image_name", "asset"],
      audience: ["audience", "segment"],
      spend: ["spend", "cost", "amount_spent", "amount spent"],
      impressions: ["impressions", "impr"],
      clicks: ["clicks", "link_clicks"],
      conversions: ["conversions", "purchases", "orders", "results"],
      revenue: ["revenue", "conversion_value", "purchase_value", "sales"],
      new_customers: ["new_customers", "new customers"],
      frequency: ["frequency"],
      currency: ["currency"],
    },
  },
};

const hit = (header: string, alias: string | RegExp) => (typeof alias === "string" ? header === alias : alias.test(header));

export function mappingFor(platform: Platform, headers: string[]): Mapping {
  const normed = headers.map(norm);
  const out: Mapping = {};
  const used = new Set<number>();
  for (const field of FIELDS) {
    for (const alias of PROFILES[platform].aliases[field] ?? []) {
      const i = normed.findIndex((h, idx) => !used.has(idx) && hit(h, alias));
      if (i >= 0) {
        out[field] = headers[i]!;
        used.add(i);
        break;
      }
    }
  }
  return out;
}

export interface Detection {
  platform: Platform;
  /** How sure the header match is: "high" when at least two platform-specific columns were found. */
  confidence: "high" | "low";
  headerRow: number;
  headers: string[];
  mapping: Mapping;
}

function signatureHits(platform: Platform, headers: string[]): number {
  const normed = headers.map(norm);
  return PROFILES[platform].signature.filter((s) => normed.some((h) => hit(h, s))).length;
}

/**
 * Find the header row (Google puts a report title and date range above it) and the platform whose
 * column names match best. Falls back to the generic format.
 */
export function detectExport(rows: string[][]): Detection {
  let best: Detection | null = null;
  let bestScore = -1;
  for (let r = 0; r < Math.min(rows.length, 6); r++) {
    const headers = rows[r]!;
    if (headers.filter((h) => h.length > 0).length < 3) continue;
    for (const platform of PLATFORMS) {
      const mapping = mappingFor(platform, headers);
      const sig = platform === "generic" ? 0 : signatureHits(platform, headers);
      const mapped = Object.keys(mapping).length;
      // Signature columns decide the platform; the number of mapped fields breaks ties.
      const score = sig * 10 + mapped;
      if (mapped >= 3 && score > bestScore) {
        bestScore = score;
        best = { platform, confidence: sig >= 2 ? "high" : "low", headerRow: r, headers, mapping };
      }
    }
    if (best && best.headerRow === r && bestScore >= 20) break;
  }
  if (best) {
    const d: Detection = best.confidence === "low" && best.platform !== "generic"
      ? { ...best, platform: "generic", mapping: { ...mappingFor("generic", best.headers), ...best.mapping } }
      : best;
    // The documented generic format counts as recognised when everything it requires is there.
    return d.platform === "generic" ? { ...d, confidence: missingRequired("generic", d.mapping).length === 0 ? "high" : "low" } : d;
  }
  const headers = rows[0] ?? [];
  return { platform: "generic", confidence: "low", headerRow: 0, headers, mapping: mappingFor("generic", headers) };
}

export interface NormalizedRow {
  day: string;
  /** Stable key of the creative inside its account: the platform's ad id, or "name:<normalised name>". */
  key: string;
  name: string;
  campaign: string | null;
  adset: string | null;
  account: string | null;
  file_name: string | null;
  audience: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  revenue: number | null;
  new_customers: number | null;
  frequency: number | null;
  currency: string | null;
}

export interface MapResult {
  rows: NormalizedRow[];
  skipped: { line: number; reason: string }[];
  warnings: string[];
  totalRows: number;
}

export const normaliseName = (s: string) => s.toLowerCase().replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[^a-z0-9]+/g, " ").trim();

/** What an import must contain, per platform, before it can be stored. */
export function missingRequired(platform: Platform, mapping: Mapping): Field[] {
  const need: Field[] = platform === "shopify" ? ["date", "creative_name", "revenue"] : ["date", "spend", "impressions"];
  const missing = need.filter((f) => !mapping[f]);
  if (platform !== "shopify" && !mapping.creative_id && !mapping.creative_name) missing.push("creative_name");
  return missing;
}

/**
 * Apply a mapping to the data rows. Rows for the same creative, day and audience are added together
 * (frequency is averaged by impressions), so breakdown exports and order-line exports collapse correctly.
 */
export function mapRows(rows: string[][], det: Pick<Detection, "headerRow" | "headers" | "platform">, mapping: Mapping): MapResult {
  const idx = (f: Field) => (mapping[f] ? det.headers.indexOf(mapping[f]!) : -1);
  const col = Object.fromEntries(FIELDS.map((f) => [f, idx(f)])) as Record<Field, number>;
  const get = (r: string[], f: Field) => (col[f] >= 0 ? (r[col[f]] ?? "").trim() : "");
  const skipped: MapResult["skipped"] = [];
  const warnings: string[] = [];
  const merged = new Map<string, NormalizedRow & { freqWeight: number }>();
  const data = rows.slice(det.headerRow + 1);
  const seenOrders = new Set<string>();
  const orderCol = det.platform === "shopify" ? det.headers.findIndex((h) => norm(h) === "name") : -1;
  const isOrdersExport = orderCol >= 0 && det.headers.some((h) => norm(h) === "financial status");
  let dated = false;

  data.forEach((r, i) => {
    const line = det.headerRow + 2 + i;
    const first = (r[0] ?? "").toLowerCase();
    if (/^(total|totals|grand total|total:)/.test(first) || r.every((v) => !v)) return;
    const day = parseDay(get(r, "date"));
    if (!day) return void skipped.push({ line, reason: "No readable date" });
    dated = true;
    const id = get(r, "creative_id");
    const rawName = get(r, "creative_name");
    const name = rawName || id;
    if (!name) return void skipped.push({ line, reason: det.platform === "shopify" ? "No UTM content or discount code" : "No ad name or ID" });
    const key = id || `name:${normaliseName(name)}`;
    let spend = parseNumber(get(r, "spend")) ?? 0;
    let impressions = Math.round(parseNumber(get(r, "impressions")) ?? 0);
    let clicks = Math.round(parseNumber(get(r, "clicks")) ?? 0);
    let conversions = parseNumber(get(r, "conversions")) ?? 0;
    const revenue = col.revenue >= 0 ? parseNumber(get(r, "revenue")) : null;
    const newCustomers = col.new_customers >= 0 ? parseNumber(get(r, "new_customers")) : null;
    const frequency = col.frequency >= 0 ? parseNumber(get(r, "frequency")) : null;
    if (det.platform === "shopify") {
      spend = 0;
      impressions = 0;
      clicks = 0;
      if (isOrdersExport) {
        // The orders export repeats an order on one row per line item; only the first carries the total.
        const order = (r[orderCol] ?? "").trim();
        if (order && seenOrders.has(order)) return;
        if (order) seenOrders.add(order);
        conversions = 1;
      }
      if (revenue === null) return void skipped.push({ line, reason: "No revenue amount" });
    } else if (clicks > impressions && impressions > 0) {
      return void skipped.push({ line, reason: "More clicks than impressions" });
    }
    const audience = get(r, "audience").slice(0, 120);
    const k = `${key}\u0000${day}\u0000${audience}`;
    const prev = merged.get(k);
    if (!prev) {
      merged.set(k, {
        day, key, name: name.slice(0, 300), campaign: get(r, "campaign") || null, adset: get(r, "adset") || null,
        account: get(r, "account") || null, file_name: get(r, "file_name") || null, audience,
        spend, impressions, clicks, conversions, revenue, new_customers: newCustomers,
        frequency, currency: get(r, "currency").toUpperCase().slice(0, 3) || null,
        freqWeight: frequency === null ? 0 : Math.max(1, impressions),
      });
    } else {
      prev.spend += spend;
      prev.clicks += clicks;
      prev.conversions += conversions;
      if (revenue !== null) prev.revenue = (prev.revenue ?? 0) + revenue;
      if (newCustomers !== null) prev.new_customers = (prev.new_customers ?? 0) + newCustomers;
      if (frequency !== null) {
        const w = Math.max(1, impressions);
        prev.frequency = ((prev.frequency ?? 0) * prev.freqWeight + frequency * w) / (prev.freqWeight + w);
        prev.freqWeight += w;
      }
      prev.impressions += impressions;
    }
  });

  const out = [...merged.values()].map(({ freqWeight: _w, ...row }) => row);
  if (dated && det.platform === "meta" && mapping.date && norm(mapping.date) === "reporting starts") {
    warnings.push("This export is not broken down by day, so results are stored on the reporting start date. Export with the Day breakdown to see trends and fatigue.");
  }
  if (det.platform !== "shopify" && col.revenue < 0) warnings.push("No revenue column found: return on ad spend will show as not available.");
  if (det.platform !== "shopify" && col.new_customers < 0) warnings.push("No new customers column found: acquisition cost will use conversions instead and say so.");
  const days = new Set(out.map((r) => r.day));
  if (out.length > 0 && days.size === 1) warnings.push("All rows fall on one day. Fatigue detection needs at least 14 days of daily results.");
  return { rows: out, skipped, warnings, totalRows: data.length };
}
