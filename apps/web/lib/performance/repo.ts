import "server-only";
/**
 * Database access for the performance area. Reads run as the signed-in user (RLS); bulk writes
 * run on the service connection after the route has checked the caller's role.
 */
import { paletteSimilarity } from "@atelier/shared";
import { asUser, parseVector, serviceDb, type Sql, type TxSql } from "../db";
import { withUrls } from "../assets";
import { activeTaste } from "../taste/repo";
import { listTracks } from "../taste/tracks";
import { cosineSim } from "../taste/aggregate";
import { EMPTY_TOTALS, type Totals } from "./metrics";
import type { DayPoint } from "./fatigue";
import type { AssetFeatures } from "./attributes";
import { matchCreative, type LinkSource } from "./match";
import type { NormalizedRow, Platform } from "./detect";
import { PLATFORM_LABEL, normaliseName } from "./detect";

export interface Range {
  from?: string | null;
  to?: string | null;
  audience?: string | null;
}

export interface LinkedAsset extends AssetFeatures {
  id: string;
  title: string | null;
  thumb_url: string;
  url: string;
  origin: string;
  license: string;
  embedding: number[] | null;
}

export interface CreativeRow {
  id: string;
  name: string;
  platform: Platform;
  external_id: string;
  campaign_name: string | null;
  adset_name: string | null;
  file_name: string | null;
  asset_id: string | null;
  link_source: LinkSource | null;
  totals: Totals;
}

type TotalsRow = {
  spend: number; impressions: number; clicks: number; conversions: number; revenue: number | null; spend_with_revenue: number;
  new_customers: number | null; spend_with_new_customers: number; days: number; first_day: string | null; last_day: string | null;
};

const TOTAL_COLS = `
  coalesce(sum(m.spend), 0)::float8 as spend,
  coalesce(sum(m.impressions), 0)::float8 as impressions,
  coalesce(sum(m.clicks), 0)::float8 as clicks,
  coalesce(sum(m.conversions), 0)::float8 as conversions,
  sum(m.revenue)::float8 as revenue,
  coalesce(sum(m.spend) filter (where m.revenue is not null), 0)::float8 as spend_with_revenue,
  sum(m.new_customers)::float8 as new_customers,
  coalesce(sum(m.spend) filter (where m.new_customers is not null), 0)::float8 as spend_with_new_customers,
  count(distinct m.day) filter (where m.impressions > 0)::int as days,
  min(m.day)::text as first_day, max(m.day)::text as last_day`;

function toTotals(r: TotalsRow): Totals {
  return { ...EMPTY_TOTALS, ...r };
}

function rangeSql(range: Range, start: number): { sql: string; params: (string | null)[] } {
  const parts: string[] = [];
  const params: (string | null)[] = [];
  if (range.from) { params.push(range.from); parts.push(`and m.day >= $${start + params.length - 1}::date`); }
  if (range.to) { params.push(range.to); parts.push(`and m.day <= $${start + params.length - 1}::date`); }
  if (range.audience !== undefined && range.audience !== null) { params.push(range.audience); parts.push(`and m.audience = $${start + params.length - 1}`); }
  return { sql: parts.join(" "), params };
}

export async function listCreatives(userId: string, workspaceId: string, range: Range = {}): Promise<CreativeRow[]> {
  const r = rangeSql(range, 2);
  const rows = await asUser(userId, (tx) =>
    tx.unsafe<(Omit<CreativeRow, "totals"> & TotalsRow)[]>(
      `select c.id, c.name, c.platform, c.external_id, c.campaign_name, c.adset_name, c.file_name, c.asset_id, c.link_source, ${TOTAL_COLS}
       from ad_creatives c left join ad_metrics_daily m on m.creative_id = c.id ${r.sql}
       where c.workspace_id = $1 group by c.id order by coalesce(sum(m.spend), 0) desc, c.name`,
      [workspaceId, ...r.params],
    ),
  );
  return rows.map(({ id, name, platform, external_id, campaign_name, adset_name, file_name, asset_id, link_source, ...t }) => ({
    id, name, platform, external_id, campaign_name, adset_name, file_name, asset_id, link_source, totals: toTotals(t),
  }));
}

export async function workspaceTotals(userId: string, workspaceId: string, range: Range = {}): Promise<Totals> {
  const r = rangeSql(range, 2);
  const [row] = await asUser(userId, (tx) =>
    tx.unsafe<TotalsRow[]>(`select ${TOTAL_COLS} from ad_metrics_daily m where m.workspace_id = $1 ${r.sql}`, [workspaceId, ...r.params]));
  return row ? toTotals(row) : EMPTY_TOTALS;
}

/** Daily series per creative over its whole history (audiences added together). */
export async function dailySeries(userId: string, workspaceId: string, creativeId?: string): Promise<Map<string, DayPoint[]>> {
  const rows = await asUser(userId, (tx) => tx<{ creative_id: string; day: string; impressions: number; clicks: number; spend: number; conversions: number; frequency: number | null }[]>`
    select creative_id, day::text as day, sum(impressions)::float8 as impressions, sum(clicks)::float8 as clicks,
      sum(spend)::float8 as spend, sum(conversions)::float8 as conversions,
      (sum(frequency * impressions) filter (where frequency is not null) / nullif(sum(impressions) filter (where frequency is not null), 0))::float8 as frequency
    from ad_metrics_daily where workspace_id = ${workspaceId} ${creativeId ? tx`and creative_id = ${creativeId}` : tx``}
    group by creative_id, day order by creative_id, day`);
  const out = new Map<string, DayPoint[]>();
  for (const { creative_id, ...p } of rows) {
    const list = out.get(creative_id) ?? [];
    list.push(p);
    out.set(creative_id, list);
  }
  return out;
}

export async function linkedAssets(userId: string, workspaceId: string, ids: string[]): Promise<Map<string, LinkedAsset>> {
  if (ids.length === 0) return new Map();
  const rows = await asUser(userId, (tx) => tx<{ id: string; source_title: string | null; storage_path: string | null; thumb_path: string | null; hotlink_url: string | null;
    origin: string; license: string; analysis: Record<string, unknown> | null; palette: { hex: string; proportion: number }[] | null; tags: string[]; brand_match: number | null; embedding: string | null }[]>`
    select id, source_title, storage_path, thumb_path, hotlink_url, origin, license, analysis, palette, tags, brand_match, embedding::text as embedding
    from assets where workspace_id = ${workspaceId} and id = any(${ids}::uuid[]) and status = 'active'`);
  const signed = await withUrls(rows);
  return new Map(signed.map((a) => [a.id, {
    id: a.id, title: a.source_title, thumb_url: a.thumb_url, url: a.url, origin: a.origin, license: a.license,
    analysis: a.analysis, palette: a.palette, tags: a.tags ?? [], brand_match: a.brand_match, embedding: parseVector(a.embedding),
  }]));
}

export interface Signals {
  /**
   * Similarity of the image to a learned taste profile (0-1), or null with the reason.
   * `basis` says whose taste: the viewer's own personal track when they have one with a profile,
   * otherwise the workspace's default track.
   */
  taste: { score: number | null; missing: string | null; basis: "personal" | "workspace" };
  /** Closeness of the image's colours to the brand kit colours (0-1), or null with the reason. */
  brand: { score: number | null; missing: string | null };
}

/** The viewer's personal taste profile if they keep one (and it has been built), else the workspace's. */
async function tasteFor(workspaceId: string, userId: string): Promise<{ centroid: number[] | null; basis: "personal" | "workspace" }> {
  try {
    const personal = (await listTracks(userId, workspaceId)).find((t) => t.kind === "personal" && t.owner_user_id === userId);
    if (personal) {
      const own = await activeTaste(workspaceId, null, personal.id);
      if (own?.centroid) return { centroid: own.centroid, basis: "personal" };
    }
  } catch (e) {
    console.warn("[performance] personal taste track unavailable:", e instanceof Error ? e.message : e);
  }
  return { centroid: (await activeTaste(workspaceId))?.centroid ?? null, basis: "workspace" };
}

/** The two non-commercial signals for a set of assets. Kept separate on purpose; never blended. */
export async function signalsFor(workspaceId: string, userId: string, assets: LinkedAsset[]): Promise<Map<string, Signals>> {
  const taste = await tasteFor(workspaceId, userId);
  const [kit] = await serviceDb()<{ colors: { hex: string }[] | null }[]>`select colors from brand_kits where workspace_id = ${workspaceId}`;
  const kitColors = (kit?.colors ?? []).filter((c) => /^#[0-9a-f]{6}$/i.test(c.hex));
  const out = new Map<string, Signals>();
  for (const a of assets) {
    let tasteScore: number | null = null;
    let tasteMissing: string | null = null;
    if (!taste.centroid) tasteMissing = "No taste profile yet";
    else if (!a.embedding) tasteMissing = "Image not analysed yet";
    else tasteScore = Math.round(Math.max(0, Math.min(1, (cosineSim(a.embedding, taste.centroid) - 0.5) / 0.4)) * 100) / 100;
    let brandScore: number | null = null;
    let brandMissing: string | null = null;
    if (kitColors.length === 0) brandMissing = "No brand colours set";
    else if (!a.palette?.length) brandMissing = "Image not analysed yet";
    else brandScore = Math.round(paletteSimilarity(a.palette, kitColors) * 100) / 100;
    out.set(a.id, { taste: { score: tasteScore, missing: tasteMissing, basis: taste.basis }, brand: { score: brandScore, missing: brandMissing } });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export interface StoreInput {
  workspaceId: string;
  userId: string | null;
  platform: Platform;
  source: "csv" | "api";
  fileName: string | null;
  rows: NormalizedRow[];
  skipped: number;
  totalRows: number;
  mapping: Record<string, string | undefined>;
  /** Account to file rows under when a row names none. */
  defaultAccount?: { externalId: string; name: string };
}
export interface StoreResult {
  import_id: string;
  rows_imported: number;
  rows_skipped: number;
  creatives: number;
  creatives_new: number;
  linked: number;
  attributed_to_ads: number;
}

const chunk = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "csv";

/**
 * Store normalised rows. Idempotent: creatives are keyed by (account, key) and results by
 * (creative, day, audience), so importing the same file twice changes nothing.
 * Shopify rows carry revenue only; they are attached to an existing ad whose id or name equals the
 * UTM content / discount code, and otherwise filed under the shop as their own rows.
 */
export async function storeRows(input: StoreInput): Promise<StoreResult> {
  const sql = serviceDb();
  return (await sql.begin(async (tx: TxSql) => {
    const ws = input.workspaceId;
    const fallback = input.defaultAccount ?? { externalId: "csv", name: `${PLATFORM_LABEL[input.platform]} (CSV)` };
    const accountIds = new Map<string, string>();
    const accountOf = async (name: string | null, currency: string | null): Promise<string> => {
      const ext = name ? slug(name) : fallback.externalId;
      const hit = accountIds.get(ext);
      if (hit) return hit;
      const [a] = await tx<{ id: string }[]>`
        insert into ad_accounts (workspace_id, platform, external_id, name, source, currency)
        values (${ws}, ${input.platform}, ${ext}, ${name ?? fallback.name}, ${input.source}, ${currency})
        on conflict (workspace_id, platform, external_id) do update set currency = coalesce(excluded.currency, ad_accounts.currency)
        returning id`;
      accountIds.set(ext, a!.id);
      return a!.id;
    };

    // Shopify: attach to existing ads where the key matches an ad id or name.
    const attach = new Map<string, string>();
    if (input.platform === "shopify") {
      const ads = await tx<{ id: string; external_id: string; name: string }[]>`
        select id, external_id, name from ad_creatives where workspace_id = ${ws} and platform <> 'shopify'`;
      const byKey = new Map<string, string | null>();
      const put = (k: string, id: string) => byKey.set(k, byKey.has(k) && byKey.get(k) !== id ? null : id);
      for (const a of ads) {
        put(a.external_id.toLowerCase(), a.id);
        put(normaliseName(a.name), a.id);
      }
      for (const r of input.rows) {
        const id = byKey.get(r.name.toLowerCase()) ?? byKey.get(normaliseName(r.name));
        if (id) attach.set(r.key, id);
      }
    }

    // Creatives.
    const before = await tx<{ n: number }[]>`select count(*)::int as n from ad_creatives where workspace_id = ${ws}`;
    const creativeIds = new Map<string, string>();
    const firstByKey = new Map<string, NormalizedRow>();
    for (const r of input.rows) if (!attach.has(r.key) && !firstByKey.has(`${r.account ?? ""}\u0000${r.key}`)) firstByKey.set(`${r.account ?? ""}\u0000${r.key}`, r);
    const toInsert: { workspace_id: string; account_id: string; platform: string; external_id: string; name: string; campaign_name: string | null; adset_name: string | null; file_name: string | null }[] = [];
    for (const r of firstByKey.values()) {
      toInsert.push({
        workspace_id: ws, account_id: await accountOf(r.account, r.currency), platform: input.platform, external_id: r.key.slice(0, 300),
        name: r.name, campaign_name: r.campaign, adset_name: r.adset, file_name: r.file_name,
      });
    }
    for (const part of chunk(toInsert, 500)) {
      const rows = await tx<{ id: string; account_id: string; external_id: string }[]>`
        insert into ad_creatives (workspace_id, account_id, platform, external_id, name, campaign_name, adset_name, file_name)
        select x.workspace_id, x.account_id, x.platform, x.external_id, x.name, x.campaign_name, x.adset_name, x.file_name
        from jsonb_to_recordset(${tx.json(part as never)}) as x(workspace_id uuid, account_id uuid, platform text, external_id text, name text, campaign_name text, adset_name text, file_name text)
        on conflict (account_id, external_id) do update set name = excluded.name,
          campaign_name = coalesce(excluded.campaign_name, ad_creatives.campaign_name),
          adset_name = coalesce(excluded.adset_name, ad_creatives.adset_name),
          file_name = coalesce(excluded.file_name, ad_creatives.file_name)
        returning id, account_id, external_id`;
      for (const c of rows) creativeIds.set(`${c.account_id}\u0000${c.external_id}`, c.id);
    }

    // Daily results.
    const metrics: { creative_id: string; workspace_id: string; day: string; audience: string; spend: number; impressions: number; clicks: number; conversions: number; revenue: number | null; new_customers: number | null; frequency: number | null }[] = [];
    let attributed = 0;
    for (const r of input.rows) {
      const attachedTo = attach.get(r.key);
      const creativeId = attachedTo ?? creativeIds.get(`${await accountOf(r.account, r.currency)}\u0000${r.key.slice(0, 300)}`);
      if (!creativeId) continue;
      if (attachedTo) attributed++;
      metrics.push({ creative_id: creativeId, workspace_id: ws, day: r.day, audience: attachedTo ? "" : r.audience, spend: r.spend, impressions: r.impressions,
        clicks: r.clicks, conversions: r.conversions, revenue: r.revenue, new_customers: r.new_customers, frequency: r.frequency });
    }
    // Rows attached to the same ad on the same day (two discount codes, say) must be one row per statement.
    const dedup = new Map<string, (typeof metrics)[number]>();
    for (const m of metrics) {
      const k = `${m.creative_id}\u0000${m.day}\u0000${m.audience}`;
      const p = dedup.get(k);
      if (!p) dedup.set(k, { ...m });
      else {
        p.spend += m.spend; p.impressions += m.impressions; p.clicks += m.clicks; p.conversions += m.conversions;
        if (m.revenue !== null) p.revenue = (p.revenue ?? 0) + m.revenue;
        if (m.new_customers !== null) p.new_customers = (p.new_customers ?? 0) + m.new_customers;
      }
    }
    const METRIC_COLS = tx`(creative_id, workspace_id, day, audience, spend, impressions, clicks, conversions, revenue, new_customers, frequency)
      select x.creative_id, x.workspace_id, x.day, x.audience, x.spend, x.impressions, x.clicks, x.conversions, x.revenue, x.new_customers, x.frequency`;
    const METRIC_SHAPE = tx`as x(creative_id uuid, workspace_id uuid, day date, audience text, spend numeric, impressions bigint, clicks bigint,
      conversions numeric, revenue numeric, new_customers numeric, frequency numeric)`;
    for (const part of chunk([...dedup.values()], 1000)) {
      if (input.platform === "shopify") {
        // Shop revenue is the source of truth for revenue and new customers; ad delivery numbers stay as they are.
        await tx`insert into ad_metrics_daily ${METRIC_COLS} from jsonb_to_recordset(${tx.json(part as never)}) ${METRIC_SHAPE}
          on conflict (creative_id, day, audience) do update set revenue = excluded.revenue,
            new_customers = coalesce(excluded.new_customers, ad_metrics_daily.new_customers),
            conversions = case when ad_metrics_daily.impressions = 0 and ad_metrics_daily.spend = 0 then excluded.conversions else ad_metrics_daily.conversions end`;
      } else {
        await tx`insert into ad_metrics_daily ${METRIC_COLS} from jsonb_to_recordset(${tx.json(part as never)}) ${METRIC_SHAPE}
          on conflict (creative_id, day, audience) do update set spend = excluded.spend, impressions = excluded.impressions,
            clicks = excluded.clicks, conversions = excluded.conversions,
            revenue = coalesce(excluded.revenue, ad_metrics_daily.revenue),
            new_customers = coalesce(excluded.new_customers, ad_metrics_daily.new_customers),
            frequency = coalesce(excluded.frequency, ad_metrics_daily.frequency)`;
      }
    }

    // Audiences named in the file become segments (notes can be added later).
    const audiences = [...new Set(input.rows.map((r) => r.audience).filter((a) => a.length > 0))].slice(0, 200);
    for (const part of chunk(audiences.map((name) => ({ workspace_id: ws, name, source: "import" })), 500)) {
      await tx`insert into ad_audiences (workspace_id, name, source)
        select x.workspace_id, x.name, x.source from jsonb_to_recordset(${tx.json(part as never)}) as x(workspace_id uuid, name text, source text)
        on conflict (workspace_id, name) do nothing`;
    }

    const linked = await autoLink(tx, ws, [...creativeIds.values()]);
    const after = await tx<{ n: number }[]>`select count(*)::int as n from ad_creatives where workspace_id = ${ws}`;
    const touched = new Set([...creativeIds.values(), ...attach.values()]).size;
    const [imp] = await tx<{ id: string }[]>`
      insert into ad_imports (workspace_id, user_id, platform, source, file_name, rows_total, rows_imported, rows_skipped, creatives_touched, creatives_linked, mapping)
      values (${ws}, ${input.userId}, ${input.platform}, ${input.source}, ${input.fileName}, ${input.totalRows}, ${dedup.size}, ${input.skipped}, ${touched}, ${linked}, ${tx.json(input.mapping as never)})
      returning id`;
    return { import_id: imp!.id, rows_imported: dedup.size, rows_skipped: input.skipped, creatives: touched, creatives_new: after[0]!.n - before[0]!.n, linked, attributed_to_ads: attributed };
  })) as StoreResult;
}

/** Run the automatic matcher over unlinked creatives (all of them, or the given ids). Returns how many were linked. */
export async function autoLink(tx: TxSql | Sql, workspaceId: string, creativeIds?: string[]): Promise<number> {
  if (creativeIds && creativeIds.length === 0) return 0;
  const creatives = await tx<{ id: string; external_id: string; name: string; file_name: string | null }[]>`
    select id, external_id, name, file_name from ad_creatives
    where workspace_id = ${workspaceId} and asset_id is null and not link_locked ${creativeIds ? tx`and id = any(${creativeIds}::uuid[])` : tx``}`;
  if (creatives.length === 0) return 0;
  const assets = await tx<{ id: string; title: string | null }[]>`
    select id, source_title as title from assets where workspace_id = ${workspaceId} and status = 'active'`;
  let n = 0;
  for (const c of creatives) {
    const m = matchCreative(c, assets);
    if (!m) continue;
    await tx`update ad_creatives set asset_id = ${m.assetId}, link_source = ${m.source} where id = ${c.id}`;
    n++;
  }
  return n;
}

/** Link or unlink by hand. Unlinking locks the row so the matcher does not put the link back. */
export async function setLink(userId: string, workspaceId: string, creativeId: string, assetId: string | null): Promise<boolean> {
  return asUser(userId, async (tx) => {
    if (assetId) {
      const [a] = await tx`select id from assets where id = ${assetId} and workspace_id = ${workspaceId} and status = 'active'`;
      if (!a) return false;
    }
    const rows = await tx`update ad_creatives set asset_id = ${assetId}, link_source = ${assetId ? "manual" : null}, link_locked = ${assetId === null}
      where id = ${creativeId} and workspace_id = ${workspaceId} returning id`;
    return rows.length === 1;
  });
}
