/**
 * Row Level Security for the performance tables (ad accounts, creatives, daily results, audiences,
 * test sets, test plans, insights, connections, benchmark opt-ins).
 * Runs against TEST_DATABASE_URL (defaults to local atelier_test). Creates its own users; never resets.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withUser } from "../src/index";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/atelier_test";
const sql = createSql(url, { max: 2 });

let alice: string, bob: string, viewer: string, editor: string;
let aliceWs: string, bobWs: string;
let bobAccount: string, bobCreative: string;

async function createUser(tag: string): Promise<string> {
  const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@rls-perf.test`}) returning id`;
  return u!.id;
}
const wsOf = async (user: string) => (await sql<{ id: string }[]>`select workspace_id as id from workspace_members where user_id = ${user} and role = 'owner'`)[0]!.id;

beforeAll(async () => {
  alice = await createUser("alice");
  bob = await createUser("bob");
  viewer = await createUser("viewer");
  editor = await createUser("editor");
  aliceWs = await wsOf(alice);
  bobWs = await wsOf(bob);
  await sql`insert into workspace_members (workspace_id, user_id, role) values (${aliceWs}, ${viewer}, 'viewer'), (${aliceWs}, ${editor}, 'editor')`;
  bobAccount = (await sql<{ id: string }[]>`insert into ad_accounts (workspace_id, platform, name) values (${bobWs}, 'meta', 'Bob account') returning id`)[0]!.id;
  bobCreative = (await sql<{ id: string }[]>`insert into ad_creatives (workspace_id, account_id, platform, external_id, name) values (${bobWs}, ${bobAccount}, 'meta', '1', 'Bob ad') returning id`)[0]!.id;
  await sql`insert into ad_metrics_daily (creative_id, workspace_id, day, spend, impressions, clicks) values (${bobCreative}, ${bobWs}, '2026-10-01', 10, 1000, 20)`;
  await sql`insert into ad_audiences (workspace_id, name) values (${bobWs}, 'Bob audience')`;
  await sql`insert into ad_test_sets (workspace_id, name, variable) values (${bobWs}, 'Bob test', 'background')`;
  await sql`insert into ad_test_plans (workspace_id, name, platform, daily_cap, total_cap, end_date) values (${bobWs}, 'Bob plan', 'meta', 10, 100, '2030-01-01')`;
  await sql`insert into ad_insights (workspace_id, kind, input_hash, source, payload) values (${bobWs}, 'attribute_narrative', 'h', 'local', '{}')`;
  await sql`insert into ad_imports (workspace_id, platform) values (${bobWs}, 'meta')`;
  await sql`insert into ad_connections (workspace_id, platform, access_token_sealed, refresh_token_sealed) values (${bobWs}, 'meta', 'sealed-access', 'sealed-refresh'), (${aliceWs}, 'meta', 'alice-sealed', null)`;
  await sql`insert into benchmark_optins (workspace_id, industry) values (${bobWs}, 'beauty')`;
});

afterAll(async () => {
  await sql.end();
});

const TABLES = ["ad_accounts", "ad_creatives", "ad_metrics_daily", "ad_audiences", "ad_test_sets", "ad_test_plans", "ad_insights", "ad_imports", "benchmark_optins"] as const;

describe("performance tables: workspace isolation", () => {
  it("every table has RLS enabled", async () => {
    const rows = await sql<{ relname: string; relrowsecurity: boolean }[]>`
      select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relname = any(${[...TABLES, "ad_connections"]})`;
    expect(rows).toHaveLength(TABLES.length + 1);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  it("a member of another workspace sees nothing", async () => {
    for (const t of TABLES) {
      const rows = await withUser(sql, alice, (tx) => tx.unsafe(`select 1 from ${t} where workspace_id = $1`, [bobWs]));
      expect(rows, t).toHaveLength(0);
    }
    const own = await withUser(sql, bob, (tx) => tx`select id from ad_creatives where workspace_id = ${bobWs}`);
    expect(own).toHaveLength(1);
  });

  it("cannot write into another workspace", async () => {
    await expect(withUser(sql, alice, (tx) => tx`insert into ad_accounts (workspace_id, platform, name) values (${bobWs}, 'meta', 'x')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, alice, (tx) => tx`insert into ad_creatives (workspace_id, account_id, platform, external_id, name) values (${bobWs}, ${bobAccount}, 'meta', '2', 'x')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, alice, (tx) => tx`insert into ad_metrics_daily (creative_id, workspace_id, day) values (${bobCreative}, ${bobWs}, '2026-10-02')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, alice, (tx) => tx`insert into ad_test_plans (workspace_id, name, platform, daily_cap, total_cap, end_date) values (${bobWs}, 'x', 'meta', 1, 2, '2030-01-01')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, alice, (tx) => tx`insert into benchmark_optins (workspace_id, industry) values (${bobWs}, 'other')`)).rejects.toThrow(/row-level security|duplicate key/);
    const upd = await withUser(sql, alice, (tx) => tx`update ad_creatives set name = 'hacked' where id = ${bobCreative} returning id`);
    expect(upd).toHaveLength(0);
    const del = await withUser(sql, alice, (tx) => tx`delete from ad_metrics_daily where creative_id = ${bobCreative} returning day`);
    expect(del).toHaveLength(0);
    const [still] = await sql`select name from ad_creatives where id = ${bobCreative}`;
    expect(still!.name).toBe("Bob ad");
  });
});

describe("performance tables: roles inside a workspace", () => {
  it("editors write, viewers only read", async () => {
    const [acc] = await withUser(sql, editor, (tx) => tx<{ id: string }[]>`insert into ad_accounts (workspace_id, platform, name) values (${aliceWs}, 'generic', 'CSV') returning id`);
    const [c] = await withUser(sql, editor, (tx) => tx<{ id: string }[]>`insert into ad_creatives (workspace_id, account_id, platform, external_id, name) values (${aliceWs}, ${acc!.id}, 'generic', 'a', 'Ad') returning id`);
    await withUser(sql, editor, (tx) => tx`insert into ad_metrics_daily (creative_id, workspace_id, day, spend, impressions) values (${c!.id}, ${aliceWs}, '2026-10-01', 5, 500)`);
    await withUser(sql, editor, (tx) => tx`insert into ad_audiences (workspace_id, name) values (${aliceWs}, 'Segment')`);
    const seen = await withUser(sql, viewer, (tx) => tx`select id from ad_creatives where workspace_id = ${aliceWs}`);
    expect(seen).toHaveLength(1);
    await expect(withUser(sql, viewer, (tx) => tx`insert into ad_audiences (workspace_id, name) values (${aliceWs}, 'Nope')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, viewer, (tx) => tx`insert into ad_test_plans (workspace_id, name, platform, daily_cap, total_cap, end_date) values (${aliceWs}, 'x', 'meta', 1, 2, '2030-01-01')`)).rejects.toThrow(/row-level security/);
    const upd = await withUser(sql, viewer, (tx) => tx`update ad_creatives set name = 'x' where id = ${c!.id} returning id`);
    expect(upd).toHaveLength(0);
  });

  it("only the owner can opt in to or out of benchmarks", async () => {
    await expect(withUser(sql, editor, (tx) => tx`insert into benchmark_optins (workspace_id, industry) values (${aliceWs}, 'beauty')`)).rejects.toThrow(/row-level security/);
    await withUser(sql, alice, (tx) => tx`insert into benchmark_optins (workspace_id, industry, opted_in_by) values (${aliceWs}, 'beauty', ${alice})`);
    const kept = await withUser(sql, editor, (tx) => tx`delete from benchmark_optins where workspace_id = ${aliceWs} returning workspace_id`);
    expect(kept).toHaveLength(0);
    const gone = await withUser(sql, alice, (tx) => tx`delete from benchmark_optins where workspace_id = ${aliceWs} returning workspace_id`);
    expect(gone).toHaveLength(1);
  });

  it("the database enforces the spending-cap rules on plans", async () => {
    await expect(withUser(sql, alice, (tx) => tx`insert into ad_test_plans (workspace_id, name, platform, daily_cap, total_cap, end_date) values (${aliceWs}, 'x', 'meta', 50, 10, '2030-01-01')`)).rejects.toThrow(/check constraint/);
    await expect(withUser(sql, alice, (tx) => tx`insert into ad_test_plans (workspace_id, name, platform, daily_cap, total_cap, end_date) values (${aliceWs}, 'x', 'meta', 0, 10, '2030-01-01')`)).rejects.toThrow(/check constraint/);
  });
});

describe("connections: tokens are never readable", () => {
  it("members see their connection's status but cannot select the sealed tokens", async () => {
    const rows = await withUser(sql, alice, (tx) => tx`select platform, status from ad_connections`);
    expect(rows).toHaveLength(1);
    await expect(withUser(sql, alice, (tx) => tx`select access_token_sealed from ad_connections`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`select refresh_token_sealed from ad_connections`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`select * from ad_connections`)).rejects.toThrow(/permission denied/);
  });
  it("nobody but the server can create, change or delete a connection", async () => {
    await expect(withUser(sql, alice, (tx) => tx`insert into ad_connections (workspace_id, platform) values (${aliceWs}, 'tiktok')`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`update ad_connections set status = 'revoked' where workspace_id = ${aliceWs}`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`delete from ad_connections where workspace_id = ${aliceWs}`)).rejects.toThrow(/permission denied/);
  });
});
