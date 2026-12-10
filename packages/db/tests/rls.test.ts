/**
 * Row Level Security tests against a real Postgres + pgvector database.
 * Requires TEST_DATABASE_URL (defaults to local atelier_test) migrated with
 * `pnpm --filter @atelier/db migrate:test`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, toVector, withUser } from "../src/index";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/atelier_test";
const sql = createSql(url, { max: 2 });

let alice: string;
let bob: string;
let aliceWs: string;
let bobWs: string;

async function createUser(email: string): Promise<string> {
  const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${email}) returning id`;
  return u!.id;
}

beforeAll(async () => {
  const stamp = Date.now();
  alice = await createUser(`alice-${stamp}@example.com`);
  bob = await createUser(`bob-${stamp}@example.com`);
  aliceWs = (await sql<{ id: string }[]>`select workspace_id as id from workspace_members where user_id = ${alice}`)[0]!.id;
  bobWs = (await sql<{ id: string }[]>`select workspace_id as id from workspace_members where user_id = ${bob}`)[0]!.id;
});

afterAll(async () => {
  await sql.end();
});

describe("signup bootstrap", () => {
  it("creates profile, owner membership, brand kit and free credits", async () => {
    const [ws] = await sql<{ credits_balance: number; plan: string }[]>`select credits_balance, plan from workspaces where id = ${aliceWs}`;
    expect(ws!.plan).toBe("free");
    expect(ws!.credits_balance).toBe(10);
    const [m] = await sql`select role from workspace_members where workspace_id = ${aliceWs} and user_id = ${alice}`;
    expect(m!.role).toBe("owner");
    const [kit] = await sql`select workspace_id from brand_kits where workspace_id = ${aliceWs}`;
    expect(kit).toBeTruthy();
    const ledger = await sql`select delta, reason from credit_ledger where workspace_id = ${aliceWs}`;
    expect(ledger).toHaveLength(1);
  });
});

describe("workspace isolation", () => {
  it("users only see their own workspaces", async () => {
    const rows = await withUser(sql, alice, (tx) => tx`select id from workspaces`);
    expect(rows.map((r) => r.id)).toEqual([aliceWs]);
  });

  it("cannot insert assets into another workspace", async () => {
    await expect(
      withUser(sql, alice, (tx) =>
        tx`insert into assets (workspace_id, origin, storage_path, license) values (${bobWs}, 'upload', 'x', 'owned')`,
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot read another workspace's assets, boards, or ledger", async () => {
    await sql`insert into assets (workspace_id, origin, storage_path, license) values (${bobWs}, 'upload', 'bob/1.png', 'owned')`;
    await sql`insert into boards (workspace_id, name) values (${bobWs}, 'Bob board')`;
    const res = await withUser(sql, alice, async (tx) => ({
      assets: await tx`select id from assets where workspace_id = ${bobWs}`,
      boards: await tx`select id from boards where workspace_id = ${bobWs}`,
      ledger: await tx`select id from credit_ledger where workspace_id = ${bobWs}`,
    }));
    expect(res.assets).toHaveLength(0);
    expect(res.boards).toHaveLength(0);
    expect(res.ledger).toHaveLength(0);
  });

  it("members can write their own workspace", async () => {
    const rows = await withUser(sql, alice, (tx) =>
      tx`insert into assets (workspace_id, origin, storage_path, license, tags) values (${aliceWs}, 'upload', 'a/1.png', 'owned', ${["beach", "summer"]}) returning id`,
    );
    expect(rows).toHaveLength(1);
    const tags = await withUser(sql, alice, (tx) => tx`select name from tags where workspace_id = ${aliceWs} order by name`);
    expect(tags.map((t) => t.name)).toEqual(["beach", "summer"]);
  });
});

describe("privileged columns and tables", () => {
  it("users cannot change credits_balance or plan", async () => {
    await expect(
      withUser(sql, alice, (tx) => tx`update workspaces set credits_balance = 999999 where id = ${aliceWs}`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withUser(sql, alice, (tx) => tx`update workspaces set plan = 'pro' where id = ${aliceWs}`),
    ).rejects.toThrow(/permission denied/);
  });

  it("owners can rename their workspace", async () => {
    const r = await withUser(sql, alice, (tx) => tx`update workspaces set name = 'Renamed' where id = ${aliceWs} returning name`);
    expect(r[0]!.name).toBe("Renamed");
  });

  it("users cannot read takedown notices or call adjust_credits", async () => {
    await expect(withUser(sql, alice, (tx) => tx`select * from takedown_notices`)).rejects.toThrow(/permission denied/);
    await expect(
      withUser(sql, alice, (tx) => tx`select adjust_credits(${aliceWs}::uuid, 1000, 'hack')`),
    ).rejects.toThrow(/permission denied/);
  });

  it("users cannot insert generations directly (credits must be reserved server-side)", async () => {
    await expect(
      withUser(sql, alice, (tx) => tx`insert into generations (workspace_id, kind) values (${aliceWs}, 'generate')`),
    ).rejects.toThrow(/permission denied/);
  });

  it("third-party saved images can never be flagged for AI training", async () => {
    await expect(
      sql`insert into assets (workspace_id, origin, storage_path, license, allow_ai_training)
          values (${aliceWs}, 'extension', 'a/2.png', 'third_party_saved', true)`,
    ).rejects.toThrow(/assets_training_owned/);
  });

  it("viewers cannot write", async () => {
    await sql`insert into workspace_members (workspace_id, user_id, role) values (${aliceWs}, ${bob}, 'viewer')`;
    const visible = await withUser(sql, bob, (tx) => tx`select id from workspaces where id = ${aliceWs}`);
    expect(visible).toHaveLength(1);
    await expect(
      withUser(sql, bob, (tx) => tx`insert into boards (workspace_id, name) values (${aliceWs}, 'nope')`),
    ).rejects.toThrow(/row-level security/);
    await sql`delete from workspace_members where workspace_id = ${aliceWs} and user_id = ${bob}`;
  });
});

describe("credits", () => {
  it("adjust_credits is atomic, refuses overdraft, and is idempotent per stripe event", async () => {
    await expect(sql`select adjust_credits(${aliceWs}::uuid, -1000, 'too much')`).rejects.toThrow(/insufficient_credits/);
    const evt = `evt_${Date.now()}`;
    const [a] = await sql`select adjust_credits(${aliceWs}::uuid, 100, 'topup', null, ${evt}) as b`;
    const [b] = await sql`select adjust_credits(${aliceWs}::uuid, 100, 'topup', null, ${evt}) as b`;
    expect(a!.b).toBe(b!.b);
    const n = await sql`select id from credit_ledger where stripe_event_id = ${evt}`;
    expect(n).toHaveLength(1);
  });
});

describe("vector search", () => {
  it("match_assets returns nearest neighbours within the caller's workspace only", async () => {
    const v = (i: number) => toVector(Array.from({ length: 768 }, (_, k) => (k === i ? 1 : 0.01)));
    await sql`insert into assets (workspace_id, origin, storage_path, license, embedding) values
      (${aliceWs}, 'upload', 'v/1', 'owned', ${v(1)}::vector),
      (${aliceWs}, 'upload', 'v/2', 'owned', ${v(2)}::vector),
      (${bobWs}, 'upload', 'v/3', 'owned', ${v(1)}::vector)`;
    const rows = await withUser(sql, alice, (tx) =>
      tx`select a.storage_path, m.similarity from match_assets(${aliceWs}::uuid, ${v(1)}::vector, 5) m join assets a on a.id = m.id`,
    );
    expect(rows[0]!.storage_path).toBe("v/1");
    expect(rows.find((r) => r.storage_path === "v/3")).toBeUndefined();
    const cross = await withUser(sql, alice, (tx) => tx`select * from match_assets(${bobWs}::uuid, ${v(1)}::vector, 5)`);
    expect(cross).toHaveLength(0);
  });
});

describe("rate limiting", () => {
  it("allows up to the limit within a window", async () => {
    const key = `test:${Date.now()}`;
    const results: boolean[] = [];
    for (let i = 0; i < 4; i++) {
      const [r] = await sql`select hit_rate_limit(${key}, 3, 60) as ok`;
      results.push(r!.ok as boolean);
    }
    expect(results).toEqual([true, true, true, false]);
  });
});
