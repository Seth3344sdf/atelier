/**
 * Database-backed: storing an import, idempotent re-import, automatic linking, Shopify attribution
 * and the read model. Uses its own fresh users and workspaces in the shared test database.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serviceDb } from "@/lib/db";
import { commitImport, previewImport } from "@/lib/performance/import";
import { autoLink, listCreatives, setLink, workspaceTotals } from "@/lib/performance/repo";
import { attributes, creativeDetail, overview } from "@/lib/performance/service";
import { benchmarks, createPlan, exportPlan, launchPlan, listAudiences, saveAudience, setBenchmarkOptIn } from "@/lib/performance/actions";
import { atelierTag } from "@/lib/performance/match";

const sample = (name: string) => readFileSync(fileURLToPath(new URL(`../../public/samples/${name}`, import.meta.url)), "utf8");
const sql = serviceDb();
let user: string;
let ws: string;

async function newUser(tag: string): Promise<{ user: string; ws: string }> {
  const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`perf-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@unit.test`}) returning id`;
  const [m] = await sql<{ workspace_id: string }[]>`select workspace_id from workspace_members where user_id = ${u!.id}`;
  return { user: u!.id, ws: m!.workspace_id };
}
async function addAsset(workspace: string, title: string, extra: { lighting?: string } = {}): Promise<string> {
  const [a] = await sql<{ id: string }[]>`
    insert into assets (workspace_id, origin, storage_path, license, source_title, analysis, palette, tags)
    values (${workspace}, 'upload', ${`${workspace}/${title}`}, 'owned', ${title},
      ${sql.json({ lighting: extra.lighting ?? "soft studio light", composition: "centred", background: "plain backdrop", subjects: ["bottle"], caption: "bottle", typography_observed: null })},
      ${sql.json([{ hex: "#c2512f", proportion: 1 }])}, ${["bottle"]})
    returning id`;
  return a!.id;
}

beforeAll(async () => {
  ({ user, ws } = await newUser("main"));
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe("CSV import end to end", () => {
  it("previews without writing", async () => {
    const p = previewImport({ csv: sample("generic-sample.csv") });
    expect(p).toMatchObject({ platform: "generic", ready: true, missing: [] });
    expect(p.summary).toMatchObject({ rows_total: 336, rows_ready: 336, rows_skipped: 0, creatives: 8, first_day: "2026-10-05", last_day: "2026-10-25" });
    expect(p.sample).toHaveLength(8);
    expect(await listCreatives(user, ws)).toHaveLength(0);
  });

  it("stores the generic sample, links by file name, and is idempotent", async () => {
    const serum = await addAsset(ws, "serum-dropper-macro.jpg", { lighting: "natural daylight" });
    await addAsset(ws, "Cleanser Splash.JPG");
    const first = await commitImport(user, { workspace_id: ws, csv: sample("generic-sample.csv"), file_name: "generic-sample.csv" });
    expect(first).toMatchObject({ platform: "generic", rows_imported: 336, rows_skipped: 0, creatives: 8, creatives_new: 8, linked: 2 });
    const before = await workspaceTotals(user, ws);
    const again = await commitImport(user, { workspace_id: ws, csv: sample("generic-sample.csv"), file_name: "generic-sample.csv" });
    expect(again).toMatchObject({ rows_imported: 336, creatives: 8, creatives_new: 0, linked: 0 });
    const after = await workspaceTotals(user, ws);
    expect(after).toEqual(before);
    const [n] = await sql<{ n: number }[]>`select count(*)::int as n from ad_metrics_daily where workspace_id = ${ws}`;
    expect(n!.n).toBe(336);
    const creatives = await listCreatives(user, ws);
    expect(creatives).toHaveLength(8);
    const linked = creatives.find((c) => c.asset_id === serum)!;
    expect(linked).toMatchObject({ name: "Serum - dropper macro", link_source: "auto_file", external_id: "gen-1001" });
    expect(linked.totals.days).toBe(21);
    expect(linked.totals.new_customers).toBeGreaterThan(0);
  });

  it("filters by date range and audience", async () => {
    const all = await workspaceTotals(user, ws);
    const week = await workspaceTotals(user, ws, { from: "2026-10-05", to: "2026-10-11" });
    const aud = await workspaceTotals(user, ws, { audience: "Women 25-34" });
    expect(week.days).toBe(7);
    expect(week.spend).toBeLessThan(all.spend);
    expect(aud.impressions).toBeLessThan(all.impressions);
    expect(aud.impressions).toBeGreaterThan(all.impressions / 2);
    const audiences = await listAudiences(user, ws);
    expect(audiences.map((a) => a.name)).toEqual(["Women 25-34", "Women 35-44"]);
    expect(audiences[0]!.totals!.creatives).toBe(8);
    expect(audiences[0]!.source).toBe("import");
  });

  it("links by Atelier tag after the fact, by hand, and respects a manual unlink", async () => {
    const tote = await addAsset(ws, "unrelated-name.jpg");
    const csv = `date,ad_name,spend,impressions,clicks\n2026-10-01,spring_ig_post_1080x1080_${atelierTag(tote)},10,2000,40\n2026-10-01,Mystery ad,10,2000,30\n`;
    const r = await commitImport(user, { workspace_id: ws, csv });
    expect(r.linked).toBe(1);
    const creatives = await listCreatives(user, ws);
    expect(creatives.find((c) => c.asset_id === tote)?.link_source).toBe("auto_id");
    const mystery = creatives.find((c) => c.name === "Mystery ad")!;
    expect(mystery.asset_id).toBeNull();
    expect(await setLink(user, ws, mystery.id, tote)).toBe(true);
    expect((await listCreatives(user, ws)).find((c) => c.id === mystery.id)).toMatchObject({ asset_id: tote, link_source: "manual" });
    // Unlink: the matcher must not put an automatic link back.
    const tagged = creatives.find((c) => c.link_source === "auto_id")!;
    expect(await setLink(user, ws, tagged.id, null)).toBe(true);
    expect(await autoLink(sql, ws)).toBe(0);
    expect((await listCreatives(user, ws)).find((c) => c.id === tagged.id)!.asset_id).toBeNull();
    // An image from another workspace cannot be linked.
    const other = await newUser("other");
    const foreign = await addAsset(other.ws, "foreign.jpg");
    expect(await setLink(user, ws, mystery.id, foreign)).toBe(false);
    expect(await setLink(other.user, other.ws, mystery.id, foreign)).toBe(false);
  });

  it("attaches Shopify revenue and new customers to the ad named in UTM content", async () => {
    const before = (await listCreatives(user, ws)).find((c) => c.name === "Mystery ad")!;
    expect(before.totals.revenue).toBeNull();
    const csv = "Day,UTM campaign,UTM content,Orders,Total sales,New customers\n2026-10-01,spring,Mystery ad,3,150.00,2\n2026-10-01,spring,Never advertised,1,20.00,1\n";
    const r = await commitImport(user, { workspace_id: ws, csv });
    expect(r).toMatchObject({ platform: "shopify", attributed_to_ads: 1, creatives_new: 1 });
    const after = (await listCreatives(user, ws)).find((c) => c.id === before.id)!;
    expect(after.totals).toMatchObject({ revenue: 150, new_customers: 2, spend: 10, impressions: 2000, clicks: 30, conversions: 0 });
    const shopOnly = (await listCreatives(user, ws)).find((c) => c.name === "Never advertised")!;
    expect(shopOnly).toMatchObject({ platform: "shopify" });
    expect(shopOnly.totals).toMatchObject({ revenue: 20, conversions: 1, spend: 0 });
  });

  it("refuses a file whose required columns are not mapped", async () => {
    await expect(commitImport(user, { workspace_id: ws, csv: "a,b,c\n1,2,3\n" })).rejects.toThrow(/Map these columns first/);
    await expect(commitImport(user, { workspace_id: ws, csv: "only a header\n" })).rejects.toThrow(/no data rows/);
  });
});

describe("read models", () => {
  it("overview: totals, CAC and ROAS with their basis, fatigue, signals and the experiment", async () => {
    const o = await overview(user, ws, {});
    expect(o.has_data).toBe(true);
    expect(o.creatives.length).toBeGreaterThanOrEqual(10);
    expect(o.audiences).toEqual(["Women 25-34", "Women 35-44"]);
    expect(o.bounds).toEqual({ first_day: "2026-10-01", last_day: "2026-10-25" });
    expect(o.totals.cac.basis).toBe("new_customers");
    expect(o.totals.roas.value).toBeGreaterThan(0);
    const serum = o.creatives.find((c) => c.name === "Serum - dropper macro")!;
    expect(serum.asset).not.toBeNull();
    expect(serum.cac).toMatchObject({ basis: "new_customers" });
    expect(serum.fatigue.status).toBe("healthy");
    expect(serum.signals).toMatchObject({ taste: { score: null, missing: "No taste profile yet", basis: "workspace" }, brand: { score: null } });
    const unlinked = o.creatives.find((c) => c.name === "Bundle - headline offer")!;
    expect(unlinked.asset).toBeNull();
    expect(unlinked.signals).toBeNull();
    expect(o.linked + o.unlinked).toBe(o.creatives.length);
    expect(o.experiment).toMatchObject({ variants_needed: 2, basis: "untested" });
    expect(o.experiment!.budget).toBeGreaterThan(0);
    expect(o.readiness.ready).toBe(false);
  });

  it("creative detail: daily series, fatigue rule and audience split", async () => {
    const o = await overview(user, ws, {});
    const id = o.creatives.find((c) => c.name === "Serum - dropper macro")!.id;
    const d = (await creativeDetail(user, ws, id))!;
    expect(d.series).toHaveLength(21);
    expect(d.fatigue.deliveryDays).toBe(21);
    expect(d.fatigue_rule).toMatch(/first 7 days/);
    expect(d.by_audience.map((a) => a.audience).sort()).toEqual(["Women 25-34", "Women 35-44"]);
    expect(d.prediction).toBeNull();
    expect(d.readiness.creatives.need).toBe(8);
    expect(await creativeDetail(user, ws, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  it("the Meta sample shows one fatigued creative", async () => {
    const m = await newUser("meta");
    const r = await commitImport(m.user, { workspace_id: m.ws, csv: sample("meta-ads-sample.csv") });
    expect(r).toMatchObject({ platform: "meta", rows_imported: 280, creatives: 10 });
    const o = await overview(m.user, m.ws, {});
    expect(o.totals.cac.basis).toBe("conversions");
    expect(o.creatives.filter((c) => c.fatigue.status === "fatigued").map((c) => c.name)).toEqual(["Linen shirt - beach morning"]);
    expect(o.accounts[0]).toMatchObject({ platform: "meta", name: "Atelier sample brand" });
  });

  it("attribute table only counts linked creatives and says when there are too few", async () => {
    const a = await attributes(user, ws, {});
    expect(a.linked).toBeLessThan(a.total_creatives);
    expect(a.narrative.source).toBe("local");
    expect(a.narrative.headline).toMatch(/Not enough linked creatives/);
  });
});

describe("taste and brand signals", () => {
  it("uses the viewer's personal taste track when they have one, the workspace's otherwise, and brand colours for brand match", async () => {
    const { toVector } = await import("@/lib/db");
    const { signalsFor, linkedAssets } = await import("@/lib/performance/repo");
    const { createTrack } = await import("@/lib/taste/tracks");
    const o = await newUser("signals");
    const unit = (i: number) => Array.from({ length: 768 }, (_, k) => (k === i ? 1 : 0));
    const [a] = await sql<{ id: string }[]>`
      insert into assets (workspace_id, origin, storage_path, license, palette, embedding)
      values (${o.ws}, 'upload', ${`${o.ws}/sig.jpg`}, 'owned', ${sql.json([{ hex: "#c2512f", proportion: 1 }])}, ${toVector(unit(0))}::vector) returning id`;
    const assets = [...(await linkedAssets(o.user, o.ws, [a!.id])).values()];
    expect(assets).toHaveLength(1);
    // Nothing set up yet.
    expect((await signalsFor(o.ws, o.user, assets)).get(a!.id)).toEqual({
      taste: { score: null, missing: "No taste profile yet", basis: "workspace" }, brand: { score: null, missing: "No brand colours set" },
    });
    // Workspace profile pointing the same way as the image; brand colours equal to the image's.
    const [def] = await sql<{ id: string }[]>`select id from taste_tracks where workspace_id = ${o.ws} and is_default`;
    await sql`insert into taste_profiles (workspace_id, track_id, version, is_active, track_active, centroid_embedding) values (${o.ws}, ${def!.id}, 1, true, true, ${toVector(unit(0))}::vector)`;
    await sql`update brand_kits set colors = ${sql.json([{ hex: "#c2512f", role: "primary" }])} where workspace_id = ${o.ws}`;
    expect((await signalsFor(o.ws, o.user, assets)).get(a!.id)).toEqual({
      taste: { score: 1, missing: null, basis: "workspace" }, brand: { score: 1, missing: null },
    });
    // A personal track with an unrelated profile: this viewer now sees their own taste, a colleague still sees the workspace's.
    const personal = await createTrack({ workspaceId: o.ws, userId: o.user, kind: "personal", name: "Mine" });
    await sql`insert into taste_profiles (workspace_id, track_id, version, is_active, track_active, centroid_embedding) values (${o.ws}, ${personal.id}, 1, false, true, ${toVector(unit(5))}::vector)`;
    expect((await signalsFor(o.ws, o.user, assets)).get(a!.id)!.taste).toEqual({ score: 0, missing: null, basis: "personal" });
    const [colleague] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`perf-colleague-${Date.now()}@unit.test`}) returning id`;
    await sql`insert into workspace_members (workspace_id, user_id, role) values (${o.ws}, ${colleague!.id}, 'editor')`;
    expect((await signalsFor(o.ws, colleague!.id, assets)).get(a!.id)!.taste).toEqual({ score: 1, missing: null, basis: "workspace" });
  });
});

describe("test plans and benchmarks", () => {
  const plan = (workspace: string) => ({
    workspace_id: workspace, name: "Background test", platform: "meta" as const, currency: "USD", daily_cap: 50, total_cap: 300,
    end_date: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
    variants: [{ label: "A (control)" }, { label: "B dark backdrop" }], stop_rules: { max_cost_per_conversion: 40, min_ctr: null, min_impressions: 1000 },
  });

  it("saves a plan, exports it, and refuses to launch without a connected account even with the right cap", async () => {
    const id = await createPlan(user, plan(ws));
    const ex = await exportPlan(user, ws, id);
    expect(ex.name).toBe("background-test.csv");
    expect(ex.csv.split("\n")).toHaveLength(4);
    await expect(launchPlan(user, ws, id, "300")).rejects.toMatchObject({ status: 409, code: "not_connected" });
    const [row] = await sql<{ status: string; launched_at: Date | null }[]>`select status, launched_at from ad_test_plans where id = ${id}`;
    expect(row).toEqual({ status: "exported", launched_at: null });
  });

  it("rejects a plan whose total cap is below the daily cap or whose end date has passed", async () => {
    await expect(createPlan(user, { ...plan(ws), total_cap: 10 })).rejects.toThrow(/total cap cannot be lower/);
    await expect(createPlan(user, { ...plan(ws), end_date: "2020-01-01" })).rejects.toThrow(/end date must be after today/);
  });

  it("benchmarks are off by default, need five opted-in workspaces, and opting out removes the data", async () => {
    expect(await benchmarks(user, ws)).toMatchObject({ opted_in: false, cells: [] });
    const industry = "electronics" as const;
    // Recent results so they fall inside the 90-day window.
    const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const members: { user: string; ws: string }[] = [];
    for (let i = 0; i < 5; i++) {
      const m = await newUser(`bench${i}`);
      members.push(m);
      await commitImport(m.user, { workspace_id: m.ws, platform: "meta", csv: `Day,Ad name,Ad ID,Amount spent (USD),Impressions,Link clicks,Purchases,Purchases conversion value\n${day},Ad,${i + 1},100,${20000 + i * 1000},${300 + i * 40},10,250\n` });
    }
    // The cell holds only workspaces that opted in for this industry; start from whatever is already there.
    const baseline = await sql<{ n: number }[]>`select count(*)::int as n from benchmark_optins where industry = ${industry}`;
    for (const m of members.slice(0, 4)) await setBenchmarkOptIn(m.user, m.ws, industry);
    const four = await benchmarks(members[0]!.user, members[0]!.ws);
    expect(four.opted_in).toBe(true);
    if (baseline[0]!.n === 0) expect(four.cells.find((c) => c.platform === "meta")).toMatchObject({ shown: false, workspaces: null, ctr: null });
    await setBenchmarkOptIn(members[4]!.user, members[4]!.ws, industry);
    const five = await benchmarks(members[0]!.user, members[0]!.ws);
    const cell = five.cells.find((c) => c.platform === "meta")!;
    expect(cell.shown).toBe(true);
    expect(cell.workspaces).toBeGreaterThanOrEqual(5);
    expect(cell.ctr!.median).toBeGreaterThan(0.01);
    expect(five.own[0]).toMatchObject({ platform: "meta", impressions: 20000 });
    expect(JSON.stringify(five)).not.toMatch(/Ad name|unit\.test/);
    // Revoke: every one of them leaves, and the cell closes again (when nothing else was in it).
    for (const m of members) await setBenchmarkOptIn(m.user, m.ws, null);
    expect(await benchmarks(members[0]!.user, members[0]!.ws)).toMatchObject({ opted_in: false, cells: [] });
    const [left] = await sql<{ n: number }[]>`select count(*)::int as n from benchmark_optins where workspace_id = any(${members.map((m) => m.ws)}::uuid[])`;
    expect(left!.n).toBe(0);
  });

  it("an editor cannot opt a workspace into benchmarks, and audiences are per workspace", async () => {
    const [e] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`perf-editor-${Date.now()}@unit.test`}) returning id`;
    await sql`insert into workspace_members (workspace_id, user_id, role) values (${ws}, ${e!.id}, 'editor')`;
    await expect(setBenchmarkOptIn(e!.id, ws, "beauty")).rejects.toThrow(/row-level security/);
    await saveAudience(e!.id, ws, "Gift buyers", "Buying for someone else in December");
    expect((await listAudiences(user, ws)).find((a) => a.name === "Gift buyers")).toMatchObject({ source: "manual", totals: null });
    const other = await newUser("aud");
    expect(await listAudiences(other.user, other.ws)).toEqual([]);
  });
});
