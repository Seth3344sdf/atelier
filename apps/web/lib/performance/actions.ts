import "server-only";
/**
 * Things the performance pages do: start generations (always through lib/generation.ts, which
 * charges credits), keep test sets, audiences and test plans, and the benchmarks opt-in.
 */
import { asUser, serviceDb } from "../db";
import { withUrls } from "../assets";
import { balance } from "../credits";
import { startGeneration } from "../generation";
import { badRequest, HttpError, notFound } from "../http";
import { ctr } from "./metrics";
import { workspaceTotals } from "./repo";
import { abInstruction, AB_LABEL, splitAndStop, variantName, type AbVariable } from "./variations";
import { aggregateBenchmarks, BENCHMARK, type Industry, type WorkspaceCell } from "./benchmarks";
import { confirmCap, planChecklist, planCsv, validatePlan, type Plan } from "./testplan";
import type { PlanRequest } from "./schemas";

const today = () => new Date().toISOString().slice(0, 10);

async function linkedCreative(userId: string, workspaceId: string, creativeId: string) {
  const [c] = await asUser(userId, (tx) => tx<{ id: string; name: string; asset_id: string | null }[]>`
    select c.id, c.name, a.id as asset_id from ad_creatives c left join assets a on a.id = c.asset_id and a.status = 'active'
    where c.id = ${creativeId} and c.workspace_id = ${workspaceId}`);
  if (!c) throw notFound("Creative not found");
  if (!c.asset_id) throw badRequest("Link this ad to an image first");
  return c as { id: string; name: string; asset_id: string };
}

async function requireCredits(workspaceId: string, needed: number) {
  if ((await balance(workspaceId)) < needed) throw new HttpError(402, "insufficient_credits", `This needs ${needed} credit${needed === 1 ? "" : "s"}`);
}

export const VARIATION_OUTPUTS = 2;

/** G11: a normal generation in variation mode from the linked image, with the brand taste on. */
export async function startVariation(userId: string, workspaceId: string, creativeId: string, prompt: string) {
  const c = await linkedCreative(userId, workspaceId, creativeId);
  const r = await startGeneration(userId, {
    workspace_id: workspaceId, mode: "variation", prompt, size_preset: "ig_post", num_outputs: VARIATION_OUTPUTS, quality: "final",
    reference_asset_ids: [], source_asset_id: c.asset_id, use_taste: true, upscale_factor: 2,
  });
  return { generation_id: r.generationId, credits: r.credits };
}

export interface TestVariant {
  label: string;
  name: string;
  control: boolean;
  asset_id: string | null;
  generation_id: string | null;
  instruction: string | null;
}

/** G12: one edit per option, each changing only the chosen variable; stored as a named test set. */
export async function createTestSet(userId: string, workspaceId: string, input: { creative_id: string; variable: AbVariable; options: number[] }) {
  const c = await linkedCreative(userId, workspaceId, input.creative_id);
  await requireCredits(workspaceId, input.options.length);
  const base = c.name.slice(0, 80);
  const variants: TestVariant[] = [{ label: "A (control)", name: variantName(base, input.variable, 0, ""), control: true, asset_id: c.asset_id, generation_id: null, instruction: null }];
  let credits = 0;
  for (const [i, opt] of input.options.entries()) {
    const ins = abInstruction(input.variable, opt);
    const r = await startGeneration(userId, {
      workspace_id: workspaceId, mode: "edit", prompt: ins.prompt, size_preset: "ig_post", num_outputs: 1, quality: "final",
      reference_asset_ids: [], source_asset_id: c.asset_id, use_taste: true, upscale_factor: 2,
    });
    credits += r.credits;
    variants.push({ label: `${String.fromCharCode(66 + i)} ${ins.label}`, name: variantName(base, input.variable, i + 1, ins.label), control: false, asset_id: null, generation_id: r.generationId, instruction: ins.prompt });
  }
  const plan = splitAndStop(variants.length, ctr(await workspaceTotals(userId, workspaceId)));
  const name = `${base} / ${AB_LABEL[input.variable].toLowerCase()} test`;
  const [row] = await asUser(userId, (tx) => tx<{ id: string }[]>`
    insert into ad_test_sets (workspace_id, creative_id, source_asset_id, name, variable, hypothesis, variants, split, stopping_rule, created_by)
    values (${workspaceId}, ${c.id}, ${c.asset_id}, ${name}, ${input.variable},
      ${`Changing only the ${AB_LABEL[input.variable].toLowerCase()} changes click-through rate.`},
      ${tx.json(variants as never)}, ${tx.json({ percent: plan.split, impressions_per_variant: plan.impressions_per_variant, detectable_lift: plan.detectable_lift, base_ctr: plan.base_ctr } as never)},
      ${plan.stopping_rule}, ${userId})
    returning id`);
  return { id: row!.id, credits, variants: variants.length };
}

export async function listTestSets(userId: string, workspaceId: string) {
  return asUser(userId, async (tx) => {
    const sets = await tx<{ id: string; name: string; variable: AbVariable; hypothesis: string; variants: TestVariant[]; split: { percent: number[]; impressions_per_variant: number | null }; stopping_rule: string; creative_id: string | null; created_at: Date }[]>`
      select id, name, variable, hypothesis, variants, split, stopping_rule, creative_id, created_at
      from ad_test_sets where workspace_id = ${workspaceId} order by created_at desc limit 50`;
    const genIds = sets.flatMap((s) => s.variants.flatMap((v) => (v.generation_id ? [v.generation_id] : [])));
    const gens = genIds.length
      ? await tx<{ id: string; status: string; error: string | null; output_asset_ids: string[] }[]>`select id, status, error, output_asset_ids from generations where id = any(${genIds}::uuid[])`
      : [];
    const genById = new Map(gens.map((g) => [g.id, g]));
    const assetIds = [...new Set(sets.flatMap((s) => s.variants.map((v) => v.asset_id ?? genById.get(v.generation_id ?? "")?.output_asset_ids[0]).filter((x): x is string => Boolean(x))))];
    const assets = assetIds.length
      ? await withUrls(await tx<{ id: string; storage_path: string | null; thumb_path: string | null; hotlink_url: string | null }[]>`
          select id, storage_path, thumb_path, hotlink_url from assets where id = any(${assetIds}::uuid[]) and status = 'active'`)
      : [];
    const thumb = new Map(assets.map((a) => [a.id, a.thumb_url]));
    return sets.map((s) => ({
      ...s,
      variants: s.variants.map((v) => {
        const g = v.generation_id ? genById.get(v.generation_id) : undefined;
        const assetId = v.asset_id ?? g?.output_asset_ids[0] ?? null;
        return { ...v, asset_id: assetId, status: v.control ? "done" : g?.status ?? "failed", error: g?.error ?? null, thumb_url: assetId ? thumb.get(assetId) ?? null : null };
      }),
    }));
  });
}

// ---------------------------------------------------------------------------
// Audiences (G16)
// ---------------------------------------------------------------------------

export async function listAudiences(userId: string, workspaceId: string) {
  return asUser(userId, async (tx) => {
    const audiences = await tx<{ id: string; name: string; notes: string; source: string }[]>`
      select id, name, notes, source from ad_audiences where workspace_id = ${workspaceId} order by name`;
    const totals = await tx<{ audience: string; spend: number; impressions: number; clicks: number; conversions: number; revenue: number | null; spend_with_revenue: number; creatives: number }[]>`
      select audience, sum(spend)::float8 as spend, sum(impressions)::float8 as impressions, sum(clicks)::float8 as clicks, sum(conversions)::float8 as conversions,
        sum(revenue)::float8 as revenue, coalesce(sum(spend) filter (where revenue is not null), 0)::float8 as spend_with_revenue, count(distinct creative_id)::int as creatives
      from ad_metrics_daily where workspace_id = ${workspaceId} and audience <> '' group by audience`;
    const best = await tx<{ audience: string; creative_id: string; name: string; asset_id: string | null; impressions: number; clicks: number }[]>`
      select distinct on (m.audience) m.audience, c.id as creative_id, c.name, c.asset_id, sum(m.impressions)::float8 as impressions, sum(m.clicks)::float8 as clicks
      from ad_metrics_daily m join ad_creatives c on c.id = m.creative_id
      where m.workspace_id = ${workspaceId} and m.audience <> ''
      group by m.audience, c.id having sum(m.impressions) >= 1000
      order by m.audience, sum(m.clicks) / nullif(sum(m.impressions), 0) desc nulls last`;
    const t = new Map(totals.map((r) => [r.audience, r]));
    const b = new Map(best.map((r) => [r.audience, r]));
    return audiences.map((a) => ({ ...a, totals: t.get(a.name) ?? null, best: b.get(a.name) ?? null }));
  });
}

export async function saveAudience(userId: string, workspaceId: string, name: string, notes: string) {
  const [row] = await asUser(userId, (tx) => tx<{ id: string }[]>`
    insert into ad_audiences (workspace_id, name, notes, source) values (${workspaceId}, ${name}, ${notes}, 'manual')
    on conflict (workspace_id, name) do update set notes = excluded.notes returning id`);
  return row!.id;
}

export async function updateAudience(userId: string, workspaceId: string, id: string, notes: string) {
  const rows = await asUser(userId, (tx) => tx`update ad_audiences set notes = ${notes} where id = ${id} and workspace_id = ${workspaceId} returning id`);
  if (rows.length === 0) throw notFound("Audience not found");
}

export async function deleteAudience(userId: string, workspaceId: string, id: string) {
  await asUser(userId, (tx) => tx`delete from ad_audiences where id = ${id} and workspace_id = ${workspaceId}`);
}

/** The instruction for a version aimed at one audience: the audience's name and notes, nothing else changes. */
export function audiencePrompt(name: string, notes: string): string {
  const n = notes.trim().replace(/[.\s]+$/, "");
  return `Make a version of this image for the audience "${name}"${n ? `: ${n}` : ""}. Adjust setting, styling and mood so it speaks to them. Keep the product, the brand look and the composition recognisable.`;
}

export async function audienceVersion(userId: string, workspaceId: string, audienceId: string, creativeId: string) {
  const [a] = await asUser(userId, (tx) => tx<{ name: string; notes: string }[]>`select name, notes from ad_audiences where id = ${audienceId} and workspace_id = ${workspaceId}`);
  if (!a) throw notFound("Audience not found");
  const c = await linkedCreative(userId, workspaceId, creativeId);
  const r = await startGeneration(userId, {
    workspace_id: workspaceId, mode: "variation", prompt: audiencePrompt(a.name, a.notes), size_preset: "ig_post", num_outputs: 1, quality: "final",
    reference_asset_ids: [], source_asset_id: c.asset_id, use_taste: true, upscale_factor: 2,
  });
  return { generation_id: r.generationId, credits: r.credits };
}

// ---------------------------------------------------------------------------
// Test plans (G17)
// ---------------------------------------------------------------------------

type PlanRow = Plan & { id: string; status: string; test_set_id: string | null; stop_reason: string | null; launched_at: Date | null; confirmed_cap: number | null; created_at: Date };

const PLAN_COLS = `id, name, platform, variants, currency, daily_cap::float8 as daily_cap, total_cap::float8 as total_cap, end_date::text as end_date,
  stop_rules, status, test_set_id, stop_reason, launched_at, confirmed_cap::float8 as confirmed_cap, created_at`;

export async function createPlan(userId: string, input: PlanRequest) {
  const plan: Plan = { name: input.name, platform: input.platform, variants: input.variants, currency: input.currency, daily_cap: input.daily_cap, total_cap: input.total_cap, end_date: input.end_date,
    stop_rules: { max_cost_per_conversion: input.stop_rules.max_cost_per_conversion ?? null, min_ctr: input.stop_rules.min_ctr ?? null, min_impressions: input.stop_rules.min_impressions } };
  const errors = validatePlan(plan, today());
  if (errors.length) throw badRequest(errors.join(" "));
  const [row] = await asUser(userId, (tx) => tx<{ id: string }[]>`
    insert into ad_test_plans (workspace_id, test_set_id, name, platform, variants, currency, daily_cap, total_cap, end_date, stop_rules, created_by)
    values (${input.workspace_id}, ${input.test_set_id ?? null}, ${plan.name}, ${plan.platform}, ${tx.json(plan.variants as never)}, ${plan.currency},
      ${plan.daily_cap}, ${plan.total_cap}, ${plan.end_date}, ${tx.json(plan.stop_rules as never)}, ${userId})
    returning id`);
  return row!.id;
}

export async function listPlans(userId: string, workspaceId: string) {
  const rows = await asUser(userId, (tx) => tx.unsafe<PlanRow[]>(`select ${PLAN_COLS} from ad_test_plans where workspace_id = $1 order by created_at desc limit 50`, [workspaceId]));
  return rows.map((p) => ({ ...p, checklist: planChecklist(p) }));
}

export async function getPlan(userId: string, workspaceId: string, id: string): Promise<PlanRow> {
  const [p] = await asUser(userId, (tx) => tx.unsafe<PlanRow[]>(`select ${PLAN_COLS} from ad_test_plans where id = $1 and workspace_id = $2`, [id, workspaceId]));
  if (!p) throw notFound("Plan not found");
  return p;
}

export async function exportPlan(userId: string, workspaceId: string, id: string): Promise<{ name: string; csv: string }> {
  const p = await getPlan(userId, workspaceId, id);
  await asUser(userId, (tx) => tx`update ad_test_plans set status = 'exported' where id = ${id} and workspace_id = ${workspaceId} and status = 'draft'`);
  return { name: `${p.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "test-plan"}.csv`, csv: planCsv(p) };
}

/**
 * Launch gate. In order: a connected account for the platform that allows managing ads, a plan
 * that is still valid today, and the total cap typed exactly. Only then is the platform called.
 */
export async function launchPlan(userId: string, workspaceId: string, id: string, typedCap: string) {
  const p = await getPlan(userId, workspaceId, id);
  if (p.status === "launched") throw badRequest("This plan has already been launched");
  const errors = validatePlan(p, today());
  if (errors.length) throw badRequest(errors.join(" "));
  const { connectionFor, launchOnPlatform } = await import("./integrations/sync");
  const conn = await connectionFor(workspaceId, p.platform);
  if (!conn) throw new HttpError(409, "not_connected", `Connect a ${p.platform === "meta" ? "Meta" : p.platform === "tiktok" ? "TikTok" : "Google"} ad account first, or export the plan and set it up by hand.`);
  if (!confirmCap(typedCap, p)) throw badRequest(`Type the total cap (${p.total_cap.toFixed(2)}) exactly to confirm.`);
  const ref = await launchOnPlatform(conn, p);
  await serviceDb()`update ad_test_plans set status = 'launched', launched_at = now(), launched_by = ${userId}, confirmed_cap = ${p.total_cap}, external_ref = ${serviceDb().json(ref as never)}
    where id = ${id} and workspace_id = ${workspaceId}`;
  return ref;
}

// ---------------------------------------------------------------------------
// Benchmarks (G18)
// ---------------------------------------------------------------------------

export async function benchmarks(userId: string, workspaceId: string) {
  const [optin] = await asUser(userId, (tx) => tx<{ industry: Industry; opted_in_at: Date }[]>`select industry, opted_in_at from benchmark_optins where workspace_id = ${workspaceId}`);
  const rules = { min_workspaces: BENCHMARK.minWorkspaces, min_impressions: BENCHMARK.minImpressions, days: BENCHMARK.days };
  if (!optin) return { opted_in: false as const, industry: null, cells: [], own: [], rules };
  // Cross-workspace read: service connection, opted-in workspaces only, numeric sums only.
  const rows = await serviceDb()<WorkspaceCell[]>`
    select m.workspace_id, o.industry, c.platform, sum(m.impressions)::float8 as impressions, sum(m.clicks)::float8 as clicks,
      sum(m.conversions)::float8 as conversions, coalesce(sum(m.spend) filter (where m.revenue is not null), 0)::float8 as spend_with_revenue,
      sum(m.revenue)::float8 as revenue
    from ad_metrics_daily m
    join ad_creatives c on c.id = m.creative_id
    join benchmark_optins o on o.workspace_id = m.workspace_id
    where o.industry = ${optin.industry} and m.day >= current_date - ${BENCHMARK.days}::int and c.platform in ('meta','tiktok','google')
    group by m.workspace_id, o.industry, c.platform`;
  const cells = aggregateBenchmarks(rows, optin.industry, ["meta", "tiktok", "google"]);
  const own = rows.filter((r) => r.workspace_id === workspaceId).map((r) => ({
    platform: r.platform, impressions: r.impressions,
    ctr: r.impressions > 0 ? r.clicks / r.impressions : null,
    cvr: r.clicks > 0 ? r.conversions / r.clicks : null,
    roas: r.revenue !== null && r.spend_with_revenue > 0 ? r.revenue / r.spend_with_revenue : null,
  }));
  return { opted_in: true as const, industry: optin.industry, opted_in_at: optin.opted_in_at, cells, own, rules };
}

export async function setBenchmarkOptIn(userId: string, workspaceId: string, industry: Industry | null) {
  await asUser(userId, (tx) =>
    industry
      ? tx`insert into benchmark_optins (workspace_id, industry, opted_in_by) values (${workspaceId}, ${industry}, ${userId})
           on conflict (workspace_id) do update set industry = excluded.industry, opted_in_by = excluded.opted_in_by, opted_in_at = now()`
      : tx`delete from benchmark_optins where workspace_id = ${workspaceId}`);
}
