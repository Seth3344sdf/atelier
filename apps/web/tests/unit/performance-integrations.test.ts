import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { mapMetaAccounts, mapMetaInsights, meta } from "@/lib/performance/integrations/meta";
import { mapTikTokReport, tiktok } from "@/lib/performance/integrations/tiktok";
import { google, mapGoogleAdsResults } from "@/lib/performance/integrations/google";
import { mapShopifyOrders, mapShopifyProductImages, normaliseShop, shopify, verifyShopifyHmac } from "@/lib/performance/integrations/shopify";
import { connectUrl, openState, sealState } from "@/lib/performance/integrations/sync";

/** Response shapes below follow each platform's public API reference; the adapters cannot be called here. */
describe("Meta insights mapping", () => {
  const data = [
    {
      ad_id: "120210000000001", ad_name: "Linen shirt - beach morning", campaign_name: "Spring", adset_name: "Broad", date_start: "2026-10-01", date_stop: "2026-10-01",
      spend: "36.98", impressions: "4227", inline_link_clicks: "59", clicks: "91", frequency: "1.30", account_currency: "USD",
      actions: [{ action_type: "link_click", value: "59" }, { action_type: "purchase", value: "2" }, { action_type: "omni_purchase", value: "2" }, { action_type: "offsite_conversion.fb_pixel_purchase", value: "2" }],
      action_values: [{ action_type: "omni_purchase", value: "111.96" }, { action_type: "purchase", value: "111.96" }],
    },
    { ad_id: "120210000000002", ad_name: "No purchases", date_start: "2026-10-01", spend: "5", impressions: "100", clicks: "3" },
    { ad_name: "no id", date_start: "2026-10-01" },
  ];
  it("maps ad-level daily rows, counts purchases once, and uses link clicks", () => {
    const rows = mapMetaInsights(data, "Sample account");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      day: "2026-10-01", key: "120210000000001", name: "Linen shirt - beach morning", campaign: "Spring", adset: "Broad", account: "Sample account", file_name: null, audience: "",
      spend: 36.98, impressions: 4227, clicks: 59, conversions: 2, revenue: 111.96, new_customers: null, frequency: 1.3, currency: "USD",
    });
    expect(rows[1]).toMatchObject({ clicks: 3, conversions: 0, revenue: null, frequency: null });
  });
  it("maps ad accounts", () => {
    expect(mapMetaAccounts([{ account_id: "123", name: "Main", currency: "EUR" }, { account_id: "9" }])).toEqual([
      { id: "123", name: "Main", currency: "EUR" }, { id: "9", name: "Ad account 9", currency: null },
    ]);
  });
  it("asks only for read access unless launching was requested", () => {
    const read = new URL(meta.authUrl({ redirectUri: "https://app.test/cb", state: "s" }));
    expect(read.hostname).toBe("www.facebook.com");
    expect(read.searchParams.get("scope")).toBe("ads_read");
    expect(new URL(meta.authUrl({ redirectUri: "https://app.test/cb", state: "s", manage: true })).searchParams.get("scope")).toBe("ads_read,ads_management");
  });
});

describe("TikTok report mapping", () => {
  it("maps the integrated report's dimensions and metrics", () => {
    const rows = mapTikTokReport([
      { dimensions: { ad_id: 1790000000000001, stat_time_day: "2026-10-01 00:00:00" }, metrics: { ad_name: "Hook A", campaign_name: "C", adgroup_name: "G", spend: "12.50", impressions: "1000", clicks: "30", conversion: "4", complete_payment: "2", total_complete_payment_value: "80.00", frequency: "1.20", currency: "USD" } },
      { dimensions: { ad_id: "2", stat_time_day: "2026-10-01 00:00:00" }, metrics: { ad_name: "Hook B", spend: "1", impressions: "10", clicks: "0", conversion: "0" } },
      { dimensions: { stat_time_day: "2026-10-01 00:00:00" }, metrics: {} },
    ], "Advertiser");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ day: "2026-10-01", key: "1790000000000001", name: "Hook A", adset: "G", spend: 12.5, impressions: 1000, clicks: 30, conversions: 2, revenue: 80, frequency: 1.2, currency: "USD" });
    expect(rows[1]).toMatchObject({ conversions: 0, revenue: null });
    expect(new URL(tiktok.authUrl({ redirectUri: "https://app.test/cb", state: "s" })).hostname).toBe("business-api.tiktok.com");
  });
});

describe("Google Ads mapping", () => {
  it("maps searchStream batches and converts micros", () => {
    const rows = mapGoogleAdsResults([
      { results: [{ adGroupAd: { ad: { id: "555", name: "Responsive 1" } }, campaign: { name: "Brand" }, adGroup: { name: "Group" }, customer: { currencyCode: "USD" }, segments: { date: "2026-10-01" }, metrics: { costMicros: "14200000", impressions: "1200", clicks: "36", conversions: 2.5, conversionsValue: 90 } }] },
      { results: [{ adGroupAd: { ad: { id: "556" } }, segments: { date: "2026-10-01" }, metrics: { costMicros: "0", impressions: "0", clicks: "0" } }, { segments: { date: "2026-10-01" } }] },
      {},
    ], "Google Ads 1");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ key: "555", name: "Responsive 1", spend: 14.2, impressions: 1200, clicks: 36, conversions: 2.5, revenue: 90, currency: "USD", adset: "Group" });
    expect(rows[1]).toMatchObject({ name: "Ad 556", revenue: null });
    const url = new URL(google.authUrl({ redirectUri: "https://app.test/cb", state: "s" }));
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/adwords");
    expect(url.searchParams.get("access_type")).toBe("offline");
  });
});

describe("Shopify mapping", () => {
  const orders = [
    { name: "#1", created_at: "2026-10-02T10:00:00-04:00", total_price: "50.00", currency: "USD", financial_status: "paid", landing_site: "/products/shirt?utm_source=meta&utm_content=Linen%20shirt%20-%20beach%20morning&utm_campaign=spring", customer: { orders_count: 1 } },
    { name: "#2", created_at: "2026-10-02T12:00:00-04:00", total_price: "30.00", currency: "USD", financial_status: "paid", landing_site: "/?utm_content=Linen%20shirt%20-%20beach%20morning", customer: { orders_count: 4 } },
    { name: "#3", created_at: "2026-10-02T13:00:00-04:00", total_price: "20.00", financial_status: "paid", landing_site: "/", discount_codes: [{ code: "MUG10" }], customer: null },
    { name: "#4", created_at: "2026-10-02T14:00:00-04:00", total_price: "99.00", financial_status: "refunded", landing_site: "/?utm_content=x" },
    { name: "#5", created_at: "2026-10-02T15:00:00-04:00", total_price: "99.00", financial_status: "paid", cancelled_at: "2026-10-03T00:00:00Z", landing_site: "/?utm_content=x" },
    { name: "#6", created_at: "2026-10-02T16:00:00-04:00", total_price: "10.00", financial_status: "paid", landing_site: "/" },
  ];
  it("attributes orders by UTM content, then discount code, and counts first orders as new customers", () => {
    const rows = mapShopifyOrders(orders, "shop.myshopify.com");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ day: "2026-10-02", name: "Linen shirt - beach morning", campaign: "spring", conversions: 2, revenue: 80, new_customers: 1, spend: 0, impressions: 0 });
    expect(rows[1]).toMatchObject({ name: "MUG10", conversions: 1, revenue: 20, new_customers: null });
  });
  it("offers only images on Shopify's CDN", () => {
    const imgs = mapShopifyProductImages([{ id: 1, title: "Shirt", handle: "shirt", images: [{ id: 1, src: "https://cdn.shopify.com/s/files/1/shirt.jpg" }, { id: 2, src: "https://evil.example/x.jpg" }, { id: 3, src: "not a url" }] }], "shop.myshopify.com");
    expect(imgs).toEqual([{ product: "Shirt", product_url: "https://shop.myshopify.com/products/shirt", src: "https://cdn.shopify.com/s/files/1/shirt.jpg" }]);
  });
  it("accepts only myshopify.com shop addresses", () => {
    expect(normaliseShop("My-Shop")).toBe("my-shop.myshopify.com");
    expect(normaliseShop("https://my-shop.myshopify.com/admin")).toBe("my-shop.myshopify.com");
    expect(normaliseShop("evil.com")).toBeNull();
    expect(normaliseShop("my-shop.myshopify.com.evil.com")).toBeNull();
    expect(normaliseShop("127.0.0.1")).toBeNull();
    expect(() => shopify.authUrl({ redirectUri: "https://app.test/cb", state: "s", shop: "evil.com" })).toThrow();
    expect(new URL(shopify.authUrl({ redirectUri: "https://app.test/cb", state: "s", shop: "my-shop" })).searchParams.get("scope")).toBe("read_orders,read_products");
  });
  it("verifies the callback signature", () => {
    const q = new URLSearchParams({ code: "abc", shop: "my-shop.myshopify.com", state: "s", timestamp: "1" });
    const sig = createHmac("sha256", "secret").update("code=abc&shop=my-shop.myshopify.com&state=s&timestamp=1").digest("hex");
    q.set("hmac", sig);
    expect(verifyShopifyHmac(q, "secret")).toBe(true);
    expect(verifyShopifyHmac(q, "other")).toBe(false);
    q.set("shop", "x.myshopify.com");
    expect(verifyShopifyHmac(q, "secret")).toBe(false);
  });
});

describe("connecting", () => {
  const base = { workspaceId: "11111111-1111-4111-8111-111111111111", workspaceSlug: "ws", userId: "22222222-2222-4222-8222-222222222222" };
  it("answers 'not configured' when the server has no keys", () => {
    for (const platform of ["meta", "tiktok", "google", "shopify"] as const) {
      expect(() => connectUrl({ ...base, platform })).toThrow(/not configured/);
    }
  });
  it("binds the OAuth state to the platform and the person who started it", () => {
    const s = sealState({ ...base, platform: "meta" });
    expect(openState(s, "meta", base.userId)?.workspaceId).toBe(base.workspaceId);
    expect(openState(s, "tiktok", base.userId)).toBeNull();
    expect(openState(s, "meta", "33333333-3333-4333-8333-333333333333")).toBeNull();
    expect(openState("garbage", "meta", base.userId)).toBeNull();
  });
});
