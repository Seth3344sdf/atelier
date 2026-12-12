import "server-only";
/**
 * Read models for the performance pages: everything a page shows comes from one of these, with
 * the sample sizes next to every number.
 */
import { createHash } from "node:crypto";
import { asUser, parseVector } from "../db";
import { claudeJsonOr } from "../ai/claude";
import { z } from "zod";
import { attributeTable, CORRELATION_CAVEAT, deriveAttributes, localNarrative, type AttributeInput, type AttributeNarrative, type AttributeRow } from "./attributes";
import { detectFatigue, FATIGUE_RULE, type Fatigue } from "./fatigue";
import { cac, ctr, cvr, roas, type Totals } from "./metrics";
import { dailySeries, linkedAssets, listCreatives, signalsFor, workspaceTotals, type CreativeRow, type LinkedAsset, type Range, type Signals } from "./repo";
import { recommendExperiment, type ExperimentRecommendation } from "./experiment";
import { AB_VARIABLES, isTopPerformer, localProposals, type AbVariable, type VariationProposal } from "./variations";
import { predictRange, readiness, type EvidenceCreative, type Prediction, type Readiness } from "./predict";

const derived = (t: Totals) => ({ ctr: ctr(t), cvr: cvr(t), cac: cac(t), roas: roas(t) });

export interface CreativeView {
  id: string;
  name: string;
  platform: string;
  campaign_name: string | null;
  file_name: string | null;
  link_source: string | null;
  asset: { id: string; thumb_url: string; title: string | null } | null;
  totals: Totals;
  ctr: number | null;
  cvr: number | null;
  cac: ReturnType<typeof cac>;
  roas: ReturnType<typeof roas>;
  fatigue: Pick<Fatigue, "status" | "reason" | "change">;
  signals: Signals | null;
  top_performer: boolean;
}

async function context(userId: string, workspaceId: string, range: Range) {
  const [creatives, totals, series] = await Promise.all([
    listCreatives(userId, workspaceId, range),
    workspaceTotals(userId, workspaceId, range),
    dailySeries(userId, workspaceId),
  ]);
  const assets = await linkedAssets(userId, workspaceId, creatives.flatMap((c) => (c.asset_id ? [c.asset_id] : [])));
  return { creatives, totals, series, assets };
}

function attributeInputs(creatives: CreativeRow[], assets: Map<string, LinkedAsset>): AttributeInput[] {
  return creatives.flatMap((c) => {
    const a = c.asset_id ? assets.get(c.asset_id) : undefined;
    return a && c.totals.impressions > 0 ? [{ creative_id: c.id, totals: c.totals, asset: a }] : [];
  });
}

async function testedVariables(userId: string, workspaceId: string): Promise<AbVariable[]> {
  const rows = await asUser(userId, (tx) => tx<{ variable: AbVariable }[]>`select distinct variable from ad_test_sets where workspace_id = ${workspaceId}`);
  return rows.map((r) => r.variable).filter((v) => (AB_VARIABLES as readonly string[]).includes(v));
}

function evidence(creatives: CreativeRow[], assets: Map<string, LinkedAsset>): EvidenceCreative[] {
  return creatives.flatMap((c) => {
    const a = c.asset_id ? assets.get(c.asset_id) : undefined;
    return a ? [{ creative_id: c.id, name: c.name, embedding: a.embedding, impressions: c.totals.impressions, clicks: c.totals.clicks, conversions: c.totals.conversions }] : [];
  });
}

export async function overview(userId: string, workspaceId: string, range: Range) {
  const { creatives, totals, series, assets } = await context(userId, workspaceId, range);
  const [signals, tested, meta] = await Promise.all([
    signalsFor(workspaceId, userId, [...assets.values()]),
    testedVariables(userId, workspaceId),
    asUser(userId, async (tx) => ({
      accounts: await tx<{ id: string; platform: string; name: string; source: string; currency: string | null }[]>`
        select id, platform, name, source, currency from ad_accounts where workspace_id = ${workspaceId} order by created_at`,
      bounds: (await tx<{ first_day: string | null; last_day: string | null }[]>`
        select min(day)::text as first_day, max(day)::text as last_day from ad_metrics_daily where workspace_id = ${workspaceId}`)[0]!,
      audiences: (await tx<{ audience: string }[]>`
        select distinct audience from ad_metrics_daily where workspace_id = ${workspaceId} and audience <> '' order by audience limit 200`).map((r) => r.audience),
      lastImport: (await tx<{ created_at: Date; file_name: string | null; platform: string }[]>`
        select created_at, file_name, platform from ad_imports where workspace_id = ${workspaceId} order by created_at desc limit 1`)[0] ?? null,
    })),
  ]);
  const wsCtr = ctr(totals);
  const rows = attributeTable(attributeInputs(creatives, assets));
  const linked = creatives.filter((c) => c.asset_id && assets.has(c.asset_id)).length;
  const views: CreativeView[] = creatives.map((c) => {
    const a = c.asset_id ? assets.get(c.asset_id) : undefined;
    const f = detectFatigue(series.get(c.id) ?? []);
    const d = derived(c.totals);
    return {
      id: c.id, name: c.name, platform: c.platform, campaign_name: c.campaign_name, file_name: c.file_name, link_source: a ? c.link_source : null,
      asset: a ? { id: a.id, thumb_url: a.thumb_url, title: a.title } : null,
      totals: c.totals, ...d,
      fatigue: { status: f.status, reason: f.reason, change: f.change },
      signals: a ? signals.get(a.id) ?? null : null,
      top_performer: Boolean(a) && isTopPerformer({ impressions: c.totals.impressions, clicks: c.totals.clicks, ctr: d.ctr }, wsCtr),
    };
  });
  const experiment: ExperimentRecommendation | null = creatives.length ? recommendExperiment({ rows, tested, totals, linked }) : null;
  return {
    has_data: creatives.length > 0,
    currency: meta.accounts.find((a) => a.currency)?.currency ?? "USD",
    range: { from: range.from ?? null, to: range.to ?? null, audience: range.audience ?? null },
    bounds: meta.bounds,
    accounts: meta.accounts,
    audiences: meta.audiences,
    last_import: meta.lastImport,
    totals: { ...totals, ...derived(totals) },
    creatives: views,
    linked,
    unlinked: creatives.length - linked,
    fatigue_rule: FATIGUE_RULE,
    experiment,
    readiness: readiness(evidence(creatives, assets)),
  };
}
export type Overview = Awaited<ReturnType<typeof overview>>;

export async function creativeDetail(userId: string, workspaceId: string, creativeId: string) {
  const { creatives, totals, series, assets } = await context(userId, workspaceId, {});
  const c = creatives.find((x) => x.id === creativeId);
  if (!c) return null;
  const a = c.asset_id ? assets.get(c.asset_id) ?? null : null;
  const points = series.get(c.id) ?? [];
  const fatigue = detectFatigue(points);
  const signals = a ? (await signalsFor(workspaceId, userId, [a])).get(a.id) ?? null : null;
  const ev = evidence(creatives, assets);
  const ready = readiness(ev);
  const prediction: Prediction | null = a?.embedding ? predictRange(a.embedding, ev, c.id) : null;
  const d = derived(c.totals);
  const byAudience = await asUser(userId, (tx) => tx<{ audience: string; spend: number; impressions: number; clicks: number; conversions: number }[]>`
    select audience, sum(spend)::float8 as spend, sum(impressions)::float8 as impressions, sum(clicks)::float8 as clicks, sum(conversions)::float8 as conversions
    from ad_metrics_daily where creative_id = ${creativeId} and audience <> '' group by audience order by sum(spend) desc`);
  return {
    creative: { id: c.id, name: c.name, platform: c.platform, external_id: c.external_id, campaign_name: c.campaign_name, adset_name: c.adset_name, file_name: c.file_name, link_source: a ? c.link_source : null },
    asset: a ? { id: a.id, thumb_url: a.thumb_url, url: a.url, title: a.title, license: a.license } : null,
    totals: { ...c.totals, ...d },
    workspace_ctr: ctr(totals),
    series: points,
    fatigue,
    fatigue_rule: FATIGUE_RULE,
    signals,
    top_performer: Boolean(a) && isTopPerformer({ impressions: c.totals.impressions, clicks: c.totals.clicks, ctr: d.ctr }, ctr(totals)),
    readiness: ready,
    prediction,
    by_audience: byAudience,
  };
}

// ---------------------------------------------------------------------------
// Attribute table and its narrative
// ---------------------------------------------------------------------------

const narrativeZod = z.object({ headline: z.string().min(1).max(300), findings: z.array(z.string().min(1).max(500)).min(1).max(4) });
const narrativeJson = {
  type: "object", additionalProperties: false, required: ["headline", "findings"],
  properties: { headline: { type: "string" }, findings: { type: "array", items: { type: "string" } } },
};

const hashOf = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

async function cached<T>(userId: string, workspaceId: string, kind: "attribute_narrative" | "variations", refId: string | null, hash: string) {
  const [row] = await asUser(userId, (tx) => tx<{ payload: T; source: "claude" | "local"; created_at: Date }[]>`
    select payload, source, created_at from ad_insights
    where workspace_id = ${workspaceId} and kind = ${kind} and input_hash = ${hash} and ref_id is not distinct from ${refId}
    order by created_at desc limit 1`);
  return row ?? null;
}

export async function attributes(userId: string, workspaceId: string, range: Range) {
  const { creatives, assets } = await context(userId, workspaceId, range);
  const inputs = attributeInputs(creatives, assets);
  const rows = attributeTable(inputs);
  const hash = hashOf(rows.map((r) => [r.key, r.with, r.without, r.ctr.clears, r.cvr.clears]));
  const hit = await cached<AttributeNarrative>(userId, workspaceId, "attribute_narrative", null, hash);
  return {
    linked: inputs.length,
    total_creatives: creatives.length,
    rows,
    narrative: hit ? { ...hit.payload, source: hit.source, created_at: hit.created_at } : { ...localNarrative(rows, inputs.length), source: "local" as const, created_at: null },
    narrative_is_cached: Boolean(hit),
    hash,
  };
}

/** Ask Claude to write up the table (templated sentences when Claude is not configured). Cached by the table's hash. */
export async function writeNarrative(userId: string, workspaceId: string, range: Range) {
  const a = await attributes(userId, workspaceId, range);
  const usable = a.rows.filter((r) => r.enough);
  const local = localNarrative(a.rows, a.linked);
  if (usable.length === 0) return { ...local, source: "local" as const };
  const table = usable.slice(0, 16).map((r) => ({
    characteristic: r.label,
    with: { creatives: r.with.creatives, impressions: r.with.impressions, ctr: r.with.ctr, cvr: r.with.cvr, roas: r.with.roas },
    without: { creatives: r.without.creatives, impressions: r.without.impressions, ctr: r.without.ctr, cvr: r.without.cvr, roas: r.without.roas },
    ctr_gap: r.ctr.lift, ctr_clears_bar: r.ctr.clears, ctr_note: r.ctr.note, cvr_gap: r.cvr.lift, cvr_clears_bar: r.cvr.clears, cvr_note: r.cvr.note,
  }));
  const { value, source } = await claudeJsonOr(
    {
      operation: "performance_attribute_narrative",
      workspaceId,
      effort: "low",
      maxTokens: 1200,
      system:
        "You write a short, sober readout of an advertising analysis for a brand's creative team. The table compares past ads that have a visual characteristic with ads that do not. " +
        "Rules: use only numbers from the table; always give the number of creatives behind a claim; call relationships correlations, never causes; " +
        "say plainly when a gap does not clear the significance bar; no hype, no advice beyond 'worth testing'; plain sentences, no markdown. " +
        "Return a one-sentence headline and 2 to 4 findings of one or two sentences each, most reliable first.",
      content: `Linked creatives analysed: ${a.linked}.\nTable (rates are fractions, gaps are relative differences of 'with' against 'without'):\n${JSON.stringify(table)}`,
      jsonSchema: narrativeJson,
      zod: narrativeZod,
    },
    () => ({ headline: local.headline, findings: local.findings }),
  );
  const payload: AttributeNarrative = { ...value, caveat: CORRELATION_CAVEAT };
  await asUser(userId, (tx) => tx`insert into ad_insights (workspace_id, kind, input_hash, source, payload) values (${workspaceId}, 'attribute_narrative', ${a.hash}, ${source}, ${tx.json(payload as never)})`);
  return { ...payload, source };
}

// ---------------------------------------------------------------------------
// Variation proposals for a top performer
// ---------------------------------------------------------------------------

const proposal = z.object({ title: z.string().min(1).max(120), keep: z.string().min(1).max(400), change: z.string().min(1).max(400), why: z.string().min(1).max(500), prompt: z.string().min(10).max(1200) });
const proposalsZod = z.object({ proposals: z.array(proposal).length(3) });
const proposalsJson = {
  type: "object", additionalProperties: false, required: ["proposals"],
  properties: { proposals: { type: "array", items: { type: "object", additionalProperties: false, required: ["title", "keep", "change", "why", "prompt"],
    properties: { title: { type: "string" }, keep: { type: "string" }, change: { type: "string" }, why: { type: "string" }, prompt: { type: "string" } } } } },
};

export async function variationProposals(userId: string, workspaceId: string, creativeId: string, opts: { generate: boolean }) {
  const { creatives, totals, assets } = await context(userId, workspaceId, {});
  const c = creatives.find((x) => x.id === creativeId);
  const a = c?.asset_id ? assets.get(c.asset_id) : undefined;
  if (!c) return null;
  const d = derived(c.totals);
  const top = Boolean(a) && isTopPerformer({ impressions: c.totals.impressions, clicks: c.totals.clicks, ctr: d.ctr }, ctr(totals));
  if (!a || !top) return { eligible: false as const, linked: Boolean(a), proposals: [] as VariationProposal[], source: null };
  const rows = attributeTable(attributeInputs(creatives, assets));
  const attrs = deriveAttributes(a);
  const hash = hashOf({ c: c.id, t: [c.totals.impressions, c.totals.clicks], rows: rows.filter((r) => r.enough).map((r) => [r.key, r.ctr.lift, r.ctr.clears]) });
  const hit = await cached<{ proposals: VariationProposal[] }>(userId, workspaceId, "variations", c.id, hash);
  if (hit) return { eligible: true as const, linked: true, proposals: hit.payload.proposals, source: hit.source };
  const local = localProposals({ name: c.name, attrs }, rows);
  if (!opts.generate) return { eligible: true as const, linked: true, proposals: local, source: "local" as const, draft: true };
  const evidenceRows = rows.filter((r) => r.enough).slice(0, 12).map((r: AttributeRow) => ({
    characteristic: r.label, this_ad_has_it: attrs[r.key], ctr_gap: r.ctr.lift, clears_bar: r.ctr.clears, creatives_with: r.with.creatives, creatives_without: r.without.creatives,
  }));
  const { value, source } = await claudeJsonOr(
    {
      operation: "performance_variations",
      workspaceId,
      effort: "low",
      maxTokens: 1800,
      system:
        "You propose three variations of an advertisement image that has performed well, for the brand's own creative team. " +
        "Each proposal changes ONE thing and keeps the rest, so the result is comparable with the original. " +
        "Use the evidence table when it supports a change and say how many creatives it rests on; when there is no evidence say it is an exploration. Never promise a result; correlations are not causes. " +
        "'prompt' is the instruction for an image model that receives the original image: one or two sentences saying what to change and what to keep, with no text or logos added. Plain language, no markdown.",
      content: `Ad: ${c.name}. Results: ${c.totals.impressions} impressions, CTR ${d.ctr}, workspace CTR ${ctr(totals)}.\n` +
        `Image analysis: ${JSON.stringify({ caption: a.analysis?.caption, composition: a.analysis?.composition, lighting: a.analysis?.lighting, background: a.analysis?.background, subjects: a.analysis?.subjects, tags: a.tags.slice(0, 12) })}\n` +
        `Evidence (correlations across past ads): ${JSON.stringify(evidenceRows)}`,
      jsonSchema: proposalsJson,
      zod: proposalsZod,
    },
    () => ({ proposals: local }),
  );
  await asUser(userId, (tx) => tx`insert into ad_insights (workspace_id, kind, ref_id, input_hash, source, payload) values (${workspaceId}, 'variations', ${c.id}, ${hash}, ${source}, ${tx.json(value as never)})`);
  return { eligible: true as const, linked: true, proposals: value.proposals, source };
}

// ---------------------------------------------------------------------------
// Estimate for any library image (G15)
// ---------------------------------------------------------------------------

export async function estimateForAsset(userId: string, workspaceId: string, assetId: string): Promise<{ readiness: Readiness; prediction: Prediction | null; reason: string | null } | null> {
  const { creatives, assets } = await context(userId, workspaceId, {});
  const [row] = await asUser(userId, (tx) => tx<{ embedding: string | null }[]>`select embedding::text as embedding from assets where id = ${assetId} and workspace_id = ${workspaceId} and status = 'active'`);
  if (!row) return null;
  const ev = evidence(creatives, assets);
  const ready = readiness(ev);
  if (!ready.ready) return { readiness: ready, prediction: null, reason: null };
  const emb = parseVector(row.embedding);
  if (!emb) return { readiness: ready, prediction: null, reason: "This image has not been analysed yet. Try again in a minute." };
  const self = creatives.find((c) => c.asset_id === assetId)?.id;
  return { readiness: ready, prediction: predictRange(emb, ev, self), reason: null };
}

