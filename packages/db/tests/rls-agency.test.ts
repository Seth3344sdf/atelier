/**
 * Row Level Security for the brand and agency tables: review links, comments, decisions,
 * notifications, campaign approvals, brand rules, brand kit files, past campaigns, consistency
 * checks, product shoots, private-model requests, and the new workspace and member columns.
 * Runs against TEST_DATABASE_URL (defaults to local atelier_test). Creates its own users; never resets.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withUser } from "../src/index";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/atelier_test";
const sql = createSql(url, { max: 2 });

let alice: string, bob: string, viewer: string, editor: string, admin: string;
let aliceWs: string, bobWs: string, clientWs: string;
let aliceAsset: string, bobAsset: string, bobLink: string, bobCampaign: string, aliceCampaign: string, aliceLink: string;
const created: string[] = [];

async function createUser(tag: string): Promise<string> {
  const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@rls-agency.test`}) returning id`;
  created.push(u!.id);
  return u!.id;
}
const wsOf = async (user: string) => (await sql<{ id: string }[]>`select workspace_id as id from workspace_members where user_id = ${user} and role = 'owner'`)[0]!.id;
const asset = async (ws: string) => (await sql<{ id: string }[]>`insert into assets (workspace_id, origin, storage_path, license) values (${ws}, 'upload', ${`rls/${Math.random()}.png`}, 'owned') returning id`)[0]!.id;
const campaign = async (ws: string) => (await sql<{ id: string }[]>`insert into campaigns (workspace_id, name) values (${ws}, 'C') returning id`)[0]!.id;
const link = async (ws: string, assets: string[]) => (await sql<{ id: string }[]>`
  insert into review_links (workspace_id, title, token_hash, token_sealed, passcode_hash, asset_ids) values (${ws}, 'L', ${`h-${Math.random()}`}, 'sealed-secret', 'pass-hash', ${assets}) returning id`)[0]!.id;

beforeAll(async () => {
  [alice, bob, viewer, editor, admin] = await Promise.all(["alice", "bob", "viewer", "editor", "admin"].map(createUser)) as [string, string, string, string, string];
  aliceWs = await wsOf(alice);
  bobWs = await wsOf(bob);
  await sql`insert into workspace_members (workspace_id, user_id, role, title) values
    (${aliceWs}, ${viewer}, 'viewer', 'client'), (${aliceWs}, ${editor}, 'editor', 'designer'), (${aliceWs}, ${admin}, 'editor', 'administrator')`;
  // A client workspace of Alice's agency that only Bob belongs to: the link must grant Alice nothing.
  clientWs = (await sql<{ id: string }[]>`insert into workspaces (slug, name, owner_id, agency_workspace_id, client_name) values (${`rls-client-${Date.now()}`}, 'Client', ${bob}, ${aliceWs}, 'Client') returning id`)[0]!.id;
  await sql`insert into workspace_members (workspace_id, user_id, role) values (${clientWs}, ${bob}, 'owner')`;
  aliceAsset = await asset(aliceWs);
  bobAsset = await asset(bobWs);
  aliceCampaign = await campaign(aliceWs);
  bobCampaign = await campaign(bobWs);
  aliceLink = await link(aliceWs, [aliceAsset]);
  bobLink = await link(bobWs, [bobAsset]);
  await sql`insert into review_comments (workspace_id, link_id, asset_id, author_kind, author_name, body) values (${bobWs}, ${bobLink}, ${bobAsset}, 'client', 'Dana', 'hello')`;
  await sql`insert into creative_decisions (workspace_id, asset_id, link_id, decision, actor_kind, actor_name) values (${bobWs}, ${bobAsset}, ${bobLink}, 'approved', 'client', 'Dana')`;
  await sql`insert into notifications (workspace_id, kind, title) values (${bobWs}, 'review_comment', 'n')`;
  await sql`insert into campaign_approvals (campaign_id, workspace_id, user_id, decision) values (${bobCampaign}, ${bobWs}, ${bob}, 'approved')`;
  await sql`insert into brand_rules (workspace_id, category, text) values (${bobWs}, 'other', 'r')`;
  await sql`insert into brand_kit_items (workspace_id, kind, extracted_text) values (${bobWs}, 'guideline', 'confidential guideline text')`;
  const [pc] = await sql<{ id: string }[]>`insert into past_campaigns (workspace_id, name) values (${bobWs}, 'P') returning id`;
  await sql`insert into past_campaign_assets (past_campaign_id, asset_id) values (${pc!.id}, ${bobAsset})`;
  await sql`insert into consistency_checks (workspace_id, asset_ids, source, results) values (${bobWs}, ${[bobAsset]}, 'local', '[]')`;
  await sql`insert into product_shoots (workspace_id, product_asset_id, scenes) values (${bobWs}, ${bobAsset}, '{studio}')`;
  await sql`insert into private_model_requests (workspace_id, user_id) values (${bobWs}, ${bob})`;
  await sql`insert into brand_rules (workspace_id, category, text) values (${clientWs}, 'other', 'client rule')`;
});

afterAll(async () => {
  await sql`delete from workspaces where id = ${clientWs}`;
  await sql`delete from workspaces where owner_id = any(${created}::uuid[])`;
  await sql`delete from auth.users where id = any(${created}::uuid[])`;
  await sql.end();
});

const TABLES = ["campaign_approvals", "review_links", "review_comments", "creative_decisions", "notifications", "brand_rules", "brand_kit_items",
  "past_campaigns", "consistency_checks", "product_shoots", "private_model_requests"] as const;

describe("agency tables: workspace isolation", () => {
  it("every table has RLS enabled", async () => {
    const rows = await sql<{ relname: string; relrowsecurity: boolean }[]>`
      select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relname = any(${[...TABLES, "past_campaign_assets"]})`;
    expect(rows).toHaveLength(TABLES.length + 1);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  it("a member of another workspace sees nothing, the owner sees their own", async () => {
    for (const t of TABLES) {
      const cols = t === "review_links" ? "id" : "1";
      const other = await withUser(sql, alice, (tx) => tx.unsafe(`select ${cols} from ${t} where workspace_id = $1`, [bobWs]));
      expect(other, t).toHaveLength(0);
      const own = await withUser(sql, bob, (tx) => tx.unsafe(`select ${cols} from ${t} where workspace_id = $1`, [bobWs]));
      expect(own.length, t).toBeGreaterThan(0);
    }
    expect(await withUser(sql, alice, (tx) => tx`select 1 from past_campaign_assets where asset_id = ${bobAsset}`)).toHaveLength(0);
    expect(await withUser(sql, bob, (tx) => tx`select 1 from past_campaign_assets where asset_id = ${bobAsset}`)).toHaveLength(1);
  });

  it("the anonymous role reads none of it: public pages go through the server, not RLS", async () => {
    for (const t of [...TABLES, "past_campaign_assets"]) {
      await expect(sql.begin(async (tx) => {
        await tx.unsafe("set local role anon");
        return tx.unsafe(`select count(*) from ${t}`);
      }), t).rejects.toThrow(/permission denied/);
    }
  });

  it("cannot write into another workspace", async () => {
    const tries: [string, (tx: Parameters<Parameters<typeof withUser>[2]>[0]) => Promise<unknown>][] = [
      ["review_links", (tx) => tx`insert into review_links (workspace_id, title, token_hash, token_sealed, asset_ids) values (${bobWs}, 'x', ${`x-${Math.random()}`}, 's', ${[bobAsset]})`],
      ["review_comments", (tx) => tx`insert into review_comments (workspace_id, asset_id, author_kind, author_user_id, author_name, body) values (${bobWs}, ${bobAsset}, 'team', ${alice}, 'A', 'x')`],
      ["creative_decisions", (tx) => tx`insert into creative_decisions (workspace_id, asset_id, decision, actor_kind, actor_user_id, actor_name) values (${bobWs}, ${bobAsset}, 'approved', 'team', ${alice}, 'A')`],
      ["campaign_approvals", (tx) => tx`insert into campaign_approvals (campaign_id, workspace_id, user_id, decision) values (${bobCampaign}, ${bobWs}, ${alice}, 'approved')`],
      ["brand_rules", (tx) => tx`insert into brand_rules (workspace_id, category, text) values (${bobWs}, 'other', 'x')`],
      ["brand_kit_items", (tx) => tx`insert into brand_kit_items (workspace_id, kind, extracted_text) values (${bobWs}, 'guideline', 'x')`],
      ["past_campaigns", (tx) => tx`insert into past_campaigns (workspace_id, name) values (${bobWs}, 'x')`],
      ["consistency_checks", (tx) => tx`insert into consistency_checks (workspace_id, asset_ids, source, results) values (${bobWs}, ${[bobAsset]}, 'local', '[]')`],
      ["product_shoots", (tx) => tx`insert into product_shoots (workspace_id, product_asset_id, scenes) values (${bobWs}, ${bobAsset}, '{studio}')`],
      ["private_model_requests", (tx) => tx`insert into private_model_requests (workspace_id, user_id) values (${bobWs}, ${alice})`],
    ];
    for (const [t, fn] of tries) await expect(withUser(sql, alice, fn), t).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, alice, (tx) => tx`insert into notifications (workspace_id, kind, title) values (${aliceWs}, 'x', 'x')`)).rejects.toThrow(/permission denied/);
    const updated = await withUser(sql, alice, (tx) => tx`update review_links set revoked_at = now() where id = ${bobLink} returning id`);
    expect(updated).toHaveLength(0);
    const deleted = await withUser(sql, alice, (tx) => tx`delete from brand_rules where workspace_id = ${bobWs} returning id`);
    expect(deleted).toHaveLength(0);
  });

  it("cannot attach another workspace's image or campaign to its own rows", async () => {
    await expect(withUser(sql, alice, (tx) => tx`insert into review_comments (workspace_id, asset_id, author_kind, author_user_id, author_name, body) values (${aliceWs}, ${bobAsset}, 'team', ${alice}, 'A', 'x')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, alice, (tx) => tx`insert into creative_decisions (workspace_id, asset_id, decision, actor_kind, actor_user_id, actor_name) values (${aliceWs}, ${bobAsset}, 'approved', 'team', ${alice}, 'A')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, alice, (tx) => tx`insert into campaign_approvals (campaign_id, workspace_id, user_id, decision) values (${bobCampaign}, ${aliceWs}, ${alice}, 'approved')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, alice, (tx) => tx`insert into brand_kit_items (workspace_id, kind, asset_id) values (${aliceWs}, 'packaging', ${bobAsset})`)).rejects.toThrow(/row-level security/);
    const [pc] = await sql<{ id: string }[]>`insert into past_campaigns (workspace_id, name) values (${aliceWs}, 'mine') returning id`;
    await expect(withUser(sql, alice, (tx) => tx`insert into past_campaign_assets (past_campaign_id, asset_id) values (${pc!.id}, ${bobAsset})`)).rejects.toThrow(/row-level security/);
  });
});

describe("agency tables: roles inside a workspace", () => {
  it("members cannot read the sealed token, the token hash or the passcode hash", async () => {
    for (const col of ["token_sealed", "token_hash", "passcode_hash"]) {
      await expect(withUser(sql, alice, (tx) => tx.unsafe(`select ${col} from review_links where id = $1`, [aliceLink])), col).rejects.toThrow(/permission denied/);
    }
    await expect(withUser(sql, alice, (tx) => tx`select * from review_links where id = ${aliceLink}`)).rejects.toThrow(/permission denied/);
    const ok = await withUser(sql, viewer, (tx) => tx`select id, title, asset_ids, expires_at, revoked_at from review_links where id = ${aliceLink}`);
    expect(ok).toHaveLength(1);
  });

  it("a viewer (client, reviewer) comments and decides as themselves and changes nothing else", async () => {
    await withUser(sql, viewer, (tx) => tx`insert into review_comments (workspace_id, link_id, asset_id, author_kind, author_user_id, author_name, body) values (${aliceWs}, ${aliceLink}, ${aliceAsset}, 'team', ${viewer}, 'V', 'looks right')`);
    await withUser(sql, viewer, (tx) => tx`insert into creative_decisions (workspace_id, asset_id, link_id, decision, actor_kind, actor_user_id, actor_name) values (${aliceWs}, ${aliceAsset}, ${aliceLink}, 'approved', 'team', ${viewer}, 'V')`);
    // Not as someone else, and not as the client.
    await expect(withUser(sql, viewer, (tx) => tx`insert into review_comments (workspace_id, asset_id, author_kind, author_user_id, author_name, body) values (${aliceWs}, ${aliceAsset}, 'team', ${alice}, 'Alice', 'forged')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, viewer, (tx) => tx`insert into review_comments (workspace_id, link_id, asset_id, author_kind, author_name, body) values (${aliceWs}, ${aliceLink}, ${aliceAsset}, 'client', 'Dana', 'forged')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, editor, (tx) => tx`insert into creative_decisions (workspace_id, asset_id, link_id, decision, actor_kind, actor_name) values (${aliceWs}, ${aliceAsset}, ${aliceLink}, 'approved', 'client', 'Dana')`)).rejects.toThrow(/row-level security/);
    for (const [t, fn] of [
      ["review_links", (tx) => tx`insert into review_links (workspace_id, title, token_hash, token_sealed, asset_ids) values (${aliceWs}, 'x', ${`v-${Math.random()}`}, 's', ${[aliceAsset]})`],
      ["brand_rules", (tx) => tx`insert into brand_rules (workspace_id, category, text) values (${aliceWs}, 'other', 'x')`],
      ["brand_kit_items", (tx) => tx`insert into brand_kit_items (workspace_id, kind, extracted_text) values (${aliceWs}, 'guideline', 'x')`],
      ["past_campaigns", (tx) => tx`insert into past_campaigns (workspace_id, name) values (${aliceWs}, 'x')`],
      ["consistency_checks", (tx) => tx`insert into consistency_checks (workspace_id, asset_ids, source, results) values (${aliceWs}, ${[aliceAsset]}, 'local', '[]')`],
      ["product_shoots", (tx) => tx`insert into product_shoots (workspace_id, product_asset_id, scenes) values (${aliceWs}, ${aliceAsset}, '{studio}')`],
      ["private_model_requests", (tx) => tx`insert into private_model_requests (workspace_id, user_id) values (${aliceWs}, ${viewer})`],
    ] as [string, (tx: Parameters<Parameters<typeof withUser>[2]>[0]) => Promise<unknown>][]) {
      await expect(withUser(sql, viewer, fn), t).rejects.toThrow(/row-level security/);
    }
    expect(await withUser(sql, viewer, (tx) => tx`update review_links set revoked_at = now() where id = ${aliceLink} returning id`)).toHaveLength(0);
    expect(await withUser(sql, viewer, (tx) => tx`update review_comments set resolved_at = now() where workspace_id = ${aliceWs} returning id`)).toHaveLength(0);
  });

  it("an editor manages links, rules and files; decisions are append-only for everyone", async () => {
    const [l] = await withUser(sql, editor, (tx) => tx<{ id: string }[]>`insert into review_links (workspace_id, title, token_hash, token_sealed, asset_ids) values (${aliceWs}, 'E', ${`e-${Math.random()}`}, 's', ${[aliceAsset]}) returning id`);
    expect(await withUser(sql, editor, (tx) => tx`update review_links set revoked_at = now() where id = ${l!.id} returning id`)).toHaveLength(1);
    await withUser(sql, editor, (tx) => tx`insert into brand_rules (workspace_id, category, text) values (${aliceWs}, 'other', 'editor rule')`);
    expect(await withUser(sql, editor, (tx) => tx`update review_comments set resolved_at = now(), resolved_by = ${editor} where workspace_id = ${aliceWs} returning id`)).toHaveLength(1);
    await expect(withUser(sql, alice, (tx) => tx`update creative_decisions set decision = 'rejected' where workspace_id = ${aliceWs}`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`delete from creative_decisions where workspace_id = ${aliceWs}`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`delete from consistency_checks where workspace_id = ${aliceWs}`)).rejects.toThrow(/permission denied/);
  });

  it("a person records only their own campaign approval", async () => {
    await withUser(sql, editor, (tx) => tx`insert into campaign_approvals (campaign_id, workspace_id, user_id, decision) values (${aliceCampaign}, ${aliceWs}, ${editor}, 'approved')`);
    await expect(withUser(sql, editor, (tx) => tx`insert into campaign_approvals (campaign_id, workspace_id, user_id, decision) values (${aliceCampaign}, ${aliceWs}, ${alice}, 'approved')`)).rejects.toThrow(/row-level security/);
    expect(await withUser(sql, alice, (tx) => tx`update campaign_approvals set decision = 'changes_requested' where campaign_id = ${aliceCampaign} and user_id = ${editor} returning user_id`)).toHaveLength(0);
  });

  it("an inferred rule cannot bind until a person has confirmed it", async () => {
    await expect(sql`insert into brand_rules (workspace_id, category, level, text, source) values (${aliceWs}, 'other', 'mandatory', 'x', 'inferred')`).rejects.toThrow(/brand_rules_confirm_before_binding/);
    await expect(sql`insert into brand_rules (workspace_id, category, level, text, source) values (${aliceWs}, 'other', 'prohibited', 'x', 'document')`).rejects.toThrow(/brand_rules_confirm_before_binding/);
    await sql`insert into brand_rules (workspace_id, category, level, text, source) values (${aliceWs}, 'other', 'experimental', 'x', 'inferred')`;
    await sql`insert into brand_rules (workspace_id, category, level, text, source, confirmed_at) values (${aliceWs}, 'other', 'mandatory', 'y', 'inferred', now())`;
  });
});

describe("workspaces and members: the new columns", () => {
  it("the agency link grants no access in either direction", async () => {
    // Alice owns the agency workspace; she is not a member of its client workspace.
    for (const t of ["workspaces", "brand_rules", "assets", "campaigns", "brand_kits", "workspace_members"]) {
      const col = t === "workspaces" ? "id" : "workspace_id";
      expect(await withUser(sql, alice, (tx) => tx.unsafe(`select 1 from ${t} where ${col} = $1`, [clientWs])), t).toHaveLength(0);
    }
    // Bob owns the client workspace; he is not a member of the agency.
    expect(await withUser(sql, bob, (tx) => tx`select 1 from workspaces where id = ${aliceWs}`)).toHaveLength(0);
    expect(await withUser(sql, bob, (tx) => tx`select 1 from assets where workspace_id = ${aliceWs}`)).toHaveLength(0);
    expect(await withUser(sql, bob, (tx) => tx`select 1 from review_links where workspace_id = ${aliceWs}`)).toHaveLength(0);
  });

  it("signed-in users cannot write the agency link, the policies, the client name or the accent", async () => {
    for (const set of ["agency_workspace_id = null", "policies = '{}'", "client_name = 'x'", "brand_accent = '#000000'"]) {
      await expect(withUser(sql, bob, (tx) => tx.unsafe(`update workspaces set ${set} where id = $1`, [clientWs])), set).rejects.toThrow(/permission denied/);
    }
    await expect(sql`update workspaces set agency_workspace_id = id where id = ${aliceWs}`).rejects.toThrow(/workspaces_not_own_agency/);
  });

  it("a title never grants more than its permission level", async () => {
    await sql`update workspace_members set title = 'administrator' where workspace_id = ${aliceWs} and user_id = ${viewer}`;
    const [m] = await sql<{ role: string; title: string | null }[]>`select role, title from workspace_members where workspace_id = ${aliceWs} and user_id = ${viewer}`;
    expect(m).toEqual({ role: "viewer", title: null });
    await sql`update workspace_members set title = 'client' where workspace_id = ${aliceWs} and user_id = ${viewer}`;
    // An unknown title is dropped rather than stored.
    await sql`update workspace_members set title = 'chief wizard' where workspace_id = ${aliceWs} and user_id = ${viewer}`;
    expect((await sql<{ title: string | null }[]>`select title from workspace_members where workspace_id = ${aliceWs} and user_id = ${viewer}`)[0]!.title).toBeNull();
    await expect(sql`insert into workspace_invites (workspace_id, email, role, title, token_hash) values (${aliceWs}, 'w@x.test', 'viewer', 'chief wizard', 'w-hash')`).rejects.toThrow(/check constraint/);
    await sql`update workspace_members set title = 'client' where workspace_id = ${aliceWs} and user_id = ${viewer}`;
  });

  it("an administrator manages members and reads the activity log; an editor does neither; nobody below owner makes an owner", async () => {
    expect(await withUser(sql, admin, (tx) => tx`update workspace_members set title = 'editor' where workspace_id = ${aliceWs} and user_id = ${editor} returning user_id`)).toHaveLength(1);
    expect(await withUser(sql, editor, (tx) => tx`update workspace_members set title = 'administrator' where workspace_id = ${aliceWs} and user_id = ${editor} returning user_id`)).toHaveLength(0);
    await expect(withUser(sql, admin, (tx) => tx`update workspace_members set role = 'owner' where workspace_id = ${aliceWs} and user_id = ${editor}`)).rejects.toThrow(/row-level security/);
    expect(await withUser(sql, admin, (tx) => tx`delete from workspace_members where workspace_id = ${aliceWs} and user_id = ${alice} returning user_id`)).toHaveLength(0);
    await expect(withUser(sql, admin, (tx) => tx`insert into workspace_invites (workspace_id, email, role, token_hash) values (${aliceWs}, 'o@x.test', 'owner', ${`o-${Math.random()}`})`)).rejects.toThrow(/row-level security/);
    await withUser(sql, admin, (tx) => tx`insert into workspace_invites (workspace_id, email, role, title, token_hash) values (${aliceWs}, 'r@x.test', 'viewer', 'reviewer', ${`r-${Math.random()}`})`);
    await expect(withUser(sql, editor, (tx) => tx`insert into workspace_invites (workspace_id, email, role, token_hash) values (${aliceWs}, 'e@x.test', 'viewer', ${`e-${Math.random()}`})`)).rejects.toThrow(/row-level security/);
    await sql`insert into audit_logs (workspace_id, actor_id, action) values (${aliceWs}, ${alice}, 'rls.test')`;
    expect((await withUser(sql, admin, (tx) => tx`select 1 from audit_logs where workspace_id = ${aliceWs} and action = 'rls.test'`)).length).toBe(1);
    expect(await withUser(sql, editor, (tx) => tx`select 1 from audit_logs where workspace_id = ${aliceWs}`)).toHaveLength(0);
    expect(await withUser(sql, admin, (tx) => tx`select 1 from audit_logs where workspace_id = ${bobWs}`)).toHaveLength(0);
  });
});
