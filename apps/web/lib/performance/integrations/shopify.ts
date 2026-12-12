import "server-only";
/**
 * Shopify Admin REST API 2025-01. Scopes: read_orders, read_products (read-only).
 *  - Orders become revenue rows keyed by UTM content (from the order's landing page) or, failing
 *    that, the first discount code, so revenue and new customers can be attributed to an ad whose
 *    id or name is used as utm_content.
 *  - Product images can be imported as brand-owned product photos, only after the person picks
 *    them and confirms they are theirs.
 * Docs: shopify.dev/docs/api/admin-rest/2025-01/resources/order
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../env";
import type { NormalizedRow } from "../detect";
import { httpJson, IntegrationError, num, type Adapter } from "./types";

const VERSION = "2025-01";
export const SHOP_RE = /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/;

export function normaliseShop(input: string): string | null {
  const s = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const full = s.includes(".") ? s : `${s}.myshopify.com`;
  return SHOP_RE.test(full) ? full : null;
}

export interface ShopifyOrder {
  name?: string;
  created_at: string;
  total_price?: string;
  currency?: string;
  financial_status?: string;
  cancelled_at?: string | null;
  landing_site?: string | null;
  discount_codes?: { code: string }[];
  customer?: { orders_count?: number } | null;
}

function utm(landing: string | null | undefined, key: string): string | null {
  if (!landing) return null;
  try {
    return new URL(landing, "https://shop.invalid").searchParams.get(key)?.trim() || null;
  } catch {
    return null;
  }
}

/** One row per (day, attribution key). Cancelled, refunded and unpaid orders are left out. */
export function mapShopifyOrders(orders: ShopifyOrder[], shopName: string | null): NormalizedRow[] {
  const merged = new Map<string, NormalizedRow>();
  for (const o of orders) {
    if (o.cancelled_at || !["paid", "partially_paid", "partially_refunded"].includes(o.financial_status ?? "paid")) continue;
    const day = (o.created_at ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const name = utm(o.landing_site, "utm_content") ?? o.discount_codes?.[0]?.code?.trim() ?? utm(o.landing_site, "utm_campaign");
    if (!name) continue;
    const key = `name:${name.toLowerCase()}`;
    const k = `${key}\u0000${day}`;
    const isNew = o.customer?.orders_count === undefined ? null : o.customer.orders_count <= 1 ? 1 : 0;
    const prev = merged.get(k);
    if (!prev) {
      merged.set(k, { day, key, name, campaign: utm(o.landing_site, "utm_campaign"), adset: null, account: shopName, file_name: null, audience: "",
        spend: 0, impressions: 0, clicks: 0, conversions: 1, revenue: num(o.total_price), new_customers: isNew, frequency: null, currency: o.currency ?? null });
    } else {
      prev.conversions += 1;
      prev.revenue = (prev.revenue ?? 0) + num(o.total_price);
      if (isNew !== null) prev.new_customers = (prev.new_customers ?? 0) + isNew;
    }
  }
  return [...merged.values()];
}

export interface ShopifyProduct {
  id: number;
  title: string;
  handle?: string;
  images?: { id: number; src: string }[];
}
export interface ProductImage {
  product: string;
  product_url: string;
  src: string;
}

/** Only images served from Shopify's own CDN are offered for import. */
export function mapShopifyProductImages(products: ShopifyProduct[], shop: string): ProductImage[] {
  return products.flatMap((p) => (p.images ?? []).flatMap((i) => {
    let host = "";
    try {
      host = new URL(i.src).hostname;
    } catch {
      return [];
    }
    return host === "cdn.shopify.com" ? [{ product: p.title, product_url: `https://${shop}/products/${p.handle ?? p.id}`, src: i.src }] : [];
  }));
}

/** Shopify signs the callback query with the app secret (hex HMAC-SHA256 over the sorted pairs without `hmac`). */
export function verifyShopifyHmac(params: URLSearchParams, secret: string): boolean {
  const given = params.get("hmac") ?? "";
  const message = [...params.entries()].filter(([k]) => k !== "hmac" && k !== "signature").sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&");
  const want = createHmac("sha256", secret).update(message).digest("hex");
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

const shopOf = (ctx: { shop?: string | null }) => {
  const shop = ctx.shop ? normaliseShop(ctx.shop) : null;
  if (!shop) throw new IntegrationError("Enter your shop's myshopify.com address");
  return shop;
};

export const shopify: Adapter = {
  platform: "shopify",
  label: "Shopify",
  envKeys: ["SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET"],
  configured: () => Boolean(env().SHOPIFY_CLIENT_ID && env().SHOPIFY_CLIENT_SECRET),
  access: "Read-only access to orders and products (read_orders, read_products). Atelier cannot change your shop.",
  authUrl: (ctx) => `https://${shopOf(ctx)}/admin/oauth/authorize?${new URLSearchParams({ client_id: env().SHOPIFY_CLIENT_ID ?? "", scope: "read_orders,read_products", redirect_uri: ctx.redirectUri, state: ctx.state })}`,
  async exchangeCode(code, ctx) {
    const r = await httpJson<{ access_token: string; scope?: string }>(`https://${shopOf(ctx)}/admin/oauth/access_token`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: env().SHOPIFY_CLIENT_ID, client_secret: env().SHOPIFY_CLIENT_SECRET, code }),
    });
    return { access_token: r.access_token, scopes: (r.scope ?? "read_orders,read_products").split(",") };
  },
  async listAccounts(_token, ctx) {
    const shop = shopOf(ctx);
    return [{ id: shop, name: shop, currency: null }];
  },
  async fetchRows(token, account, range, ctx) {
    const shop = shopOf(ctx);
    const out: ShopifyOrder[] = [];
    let sinceId = "0";
    for (let page = 0; page < 40; page++) {
      const r = await httpJson<{ orders: (ShopifyOrder & { id: number })[] }>(
        `https://${shop}/admin/api/${VERSION}/orders.json?${new URLSearchParams({
          status: "any", limit: "250", since_id: sinceId, created_at_min: `${range.from}T00:00:00Z`, created_at_max: `${range.to}T23:59:59Z`,
          fields: "id,name,created_at,total_price,currency,financial_status,cancelled_at,landing_site,discount_codes,customer",
        })}`, { headers: { "X-Shopify-Access-Token": token } });
      const orders = r.orders ?? [];
      out.push(...orders);
      if (orders.length < 250) break;
      sinceId = String(orders.at(-1)!.id);
    }
    return mapShopifyOrders(out, account.name);
  },
};

export async function listProductImages(token: string, shop: string): Promise<ProductImage[]> {
  const s = shopOf({ shop });
  const r = await httpJson<{ products: ShopifyProduct[] }>(`https://${s}/admin/api/${VERSION}/products.json?fields=id,title,handle,images&limit=100`, { headers: { "X-Shopify-Access-Token": token } });
  return mapShopifyProductImages(r.products ?? [], s).slice(0, 200);
}
