/**
 * Row Level Security for taste advanced (T8): taste_models, taste_attributes, the `excluded` flag
 * on taste_signals, and the new server-only columns on taste_tracks, taste_profiles and
 * taste_predictions. Runs against TEST_DATABASE_URL (defaults to local atelier_test); creates its own users.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withUser } from "../src/index";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/atelier_test";
const sql = createSql(url, { max: 2 });

let alice: string; // owner
let bob: string; // editor in Alice's workspace
let vic: string; // viewer in Alice's workspace
let eve: string; // not a member
let ws: string;
let brand: string;
let alicePersonal: string;
let asset: string;
let brandSignal: string;
let personalSignal: string;
const users: string[] = [];

async function createUser(tag: string): Promise<string> {
  const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`rls-taste-adv-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`}) returning id`;
  users.push(u!.id);
  return u!.id;
}
const wsOf = async (user: string) => (await sql<{ id: string }[]>`select workspace_id as id from workspace_members where user_id = ${user} and role = 'owner'`)[0]!.id;

beforeAll(async () => {
  alice = await createUser("alice");
  bob = await createUser("bob");
  vic = await createUser("vic");
  eve = await createUser("eve");
  ws = await wsOf(alice);
  await sql`insert into workspace_members (workspace_id, user_id, role) values (${ws}, ${bob}, 'editor'), (${ws}, ${vic}, 'viewer')`;
  brand = (await sql<{ id: string }[]>`select public.default_taste_track(${ws}::uuid) as id`)[0]!.id;
  alicePersonal = (await withUser(sql, alice, (tx) => tx<{ id: string }[]>`
    insert into taste_tracks (workspace_id, kind, name, owner_user_id) values (${ws}, 'personal', 'Alice', ${alice}) returning id`))[0]!.id;
  asset = (await sql<{ id: string }[]>`insert into assets (workspace_id, created_by, origin, storage_path, license) values (${ws}, ${alice}, 'generated', 'rls-taste-adv/1.png', 'generated') returning id`)[0]!.id;
  brandSignal = (await sql<{ id: string }[]>`insert into taste_signals (workspace_id, track_id, asset_id, user_id, kind) values (${ws}, ${brand}, ${asset}, ${bob}, 'approve') returning id`)[0]!.id;
  personalSignal = (await sql<{ id: string }[]>`insert into taste_signals (workspace_id, track_id, asset_id, user_id, kind) values (${ws}, ${alicePersonal}, ${asset}, ${alice}, 'favourite') returning id`)[0]!.id;
  await sql`insert into taste_models (workspace_id, track_id, user_id, version, model_version, params, evidence_key, train_pairs) values
    (${ws}, ${brand}, null, 1, 'pairwise-logit-1', '{}'::jsonb, 'k1', 8),
    (${ws}, ${brand}, ${alice}, 1, 'pairwise-logit-1', '{}'::jsonb, 'k2', 7),
    (${ws}, ${brand}, ${bob}, 1, 'pairwise-logit-1', '{}'::jsonb, 'k3', 6),
    (${ws}, ${alicePersonal}, null, 1, 'pairwise-logit-1', '{}'::jsonb, 'k4', 9)`;
  await sql`insert into taste_attributes (workspace_id, asset_id, key, value, confidence, model_version) values (${ws}, ${asset}, 'lighting', 'soft window light', 0.4, 'local')`;
});

afterAll(async () => {
  await sql`delete from workspaces where owner_id = any(${users}::uuid[])`;
  await sql`delete from auth.users where id = any(${users}::uuid[])`;
  await sql.end();
});

describe("taste_models", () => {
  const seen = async (user: string) =>
    (await withUser(sql, user, (tx) => tx<{ track_id: string; user_id: string | null }[]>`select track_id, user_id from taste_models where workspace_id = ${ws} order by evidence_key`)).map((r) => `${r.track_id === brand ? "brand" : "personal"}:${r.user_id === null ? "all" : r.user_id === alice ? "alice" : "bob"}`);

  it("members see the shared model and their own; a personal track's model only its owner; outsiders nothing", async () => {
    expect(await seen(alice)).toEqual(["brand:all", "brand:alice", "personal:all"]);
    expect(await seen(bob)).toEqual(["brand:all", "brand:bob"]);
    expect(await seen(vic)).toEqual(["brand:all"]);
    expect(await seen(eve)).toEqual([]);
  });

  it("nobody but the server writes a model", async () => {
    await expect(withUser(sql, alice, (tx) => tx`insert into taste_models (workspace_id, track_id, version, model_version, params, evidence_key) values (${ws}, ${brand}, 9, 'x', '{}'::jsonb, 'forged')`)).rejects.toThrow(/permission denied|row-level security/);
    await expect(withUser(sql, alice, (tx) => tx`update taste_models set holdout_correct = 99 where workspace_id = ${ws}`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`delete from taste_models where workspace_id = ${ws}`)).rejects.toThrow(/permission denied/);
  });
});

describe("taste_attributes", () => {
  it("members read; outsiders do not", async () => {
    const read = (user: string) => withUser(sql, user, (tx) => tx<{ value: string }[]>`select value from taste_attributes where asset_id = ${asset}`);
    expect(await read(vic)).toHaveLength(1);
    expect(await read(eve)).toHaveLength(0);
  });

  it("editors may only write corrections, under their own name; viewers and outsiders nothing", async () => {
    const correct = (user: string, by: string, source = "correction") => withUser(sql, user, (tx) => tx`
      update taste_attributes set value = 'hard flash', confidence = 1, source = ${source}, original_value = 'soft window light', corrected_by = ${by}, corrected_at = now()
      where asset_id = ${asset} and key = 'lighting' returning id`);
    expect(await correct(vic, vic)).toHaveLength(0); // no row is visible to update
    expect(await correct(eve, eve)).toHaveLength(0);
    await expect(correct(bob, alice)).rejects.toThrow(/row-level security/); // not in someone else's name
    await expect(correct(bob, bob, "model")).rejects.toThrow(/row-level security/); // cannot pose as the model
    expect(await correct(bob, bob)).toHaveLength(1);
    await expect(withUser(sql, bob, (tx) => tx`insert into taste_attributes (workspace_id, asset_id, key, value, confidence, model_version) values (${ws}, ${asset}, 'mood', 'calm', 0.99, 'forged')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, vic, (tx) => tx`insert into taste_attributes (workspace_id, asset_id, key, value, confidence, model_version, source, corrected_by) values (${ws}, ${asset}, 'mood', 'calm', 1, 'person', 'correction', ${vic})`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, bob, (tx) => tx`update taste_attributes set model_version = 'forged' where asset_id = ${asset}`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, bob, (tx) => tx`delete from taste_attributes where asset_id = ${asset}`)).rejects.toThrow(/permission denied/);
  });
});

describe("excluding one interaction from learning", () => {
  const exclude = (user: string, id: string) => withUser(sql, user, (tx) => tx`update taste_signals set excluded = true, excluded_by = ${user}, excluded_at = now() where id = ${id} returning id`);

  it("editors can, on tracks they can see; viewers and outsiders cannot", async () => {
    expect(await exclude(vic, brandSignal)).toHaveLength(0);
    expect(await exclude(eve, brandSignal)).toHaveLength(0);
    expect(await exclude(bob, personalSignal)).toHaveLength(0); // Alice's personal profile
    expect(await exclude(bob, brandSignal)).toHaveLength(1);
    expect(await exclude(alice, personalSignal)).toHaveLength(1);
  });

  it("only the exclusion can be changed, never what the signal says", async () => {
    await expect(withUser(sql, bob, (tx) => tx`update taste_signals set kind = 'reject' where id = ${brandSignal}`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, bob, (tx) => tx`update taste_signals set track_id = ${alicePersonal} where id = ${brandSignal}`)).rejects.toThrow(/permission denied/);
  });

  it("accepts the four new kinds and still refuses unknown ones", async () => {
    await sql`insert into taste_signals (workspace_id, track_id, asset_id, user_id, kind) values (${ws}, ${brand}, ${asset}, ${alice}, 'skip'), (${ws}, ${brand}, ${asset}, ${alice}, 'view'), (${ws}, ${brand}, ${asset}, ${alice}, 'engage'), (${ws}, ${brand}, ${asset}, ${alice}, 'dislike')`;
    await expect(sql`insert into taste_signals (workspace_id, track_id, asset_id, user_id, kind) values (${ws}, ${brand}, ${asset}, ${alice}, 'hover')`).rejects.toThrow(/taste_signals_kind_check/);
  });
});

describe("server-only columns", () => {
  it("members cannot write a track's settings, translations or blend, nor a prediction's record", async () => {
    await expect(withUser(sql, alice, (tx) => tx`update taste_tracks set settings = '{"weights":{"skip":-99}}'::jsonb where id = ${brand}`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`update taste_tracks set translations = '{}'::jsonb where id = ${brand}`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`update taste_tracks set blend = '{}'::jsonb where id = ${brand}`)).rejects.toThrow(/permission denied/);
    await sql`insert into taste_predictions (workspace_id, track_id, context, subject_id, candidates, predicted_id, holdout, model_version, confidence) values (${ws}, ${brand}, 'draft_pick', 'adv-g1', '["a","b"]'::jsonb, 'a', true, 'pairwise-logit-1 v1', 0.6)`;
    await expect(withUser(sql, alice, (tx) => tx`update taste_predictions set correct = true, chosen_id = 'a' where workspace_id = ${ws}`)).rejects.toThrow(/permission denied/);
    const [p] = await withUser(sql, vic, (tx) => tx<{ holdout: boolean; model_version: string; confidence: number }[]>`select holdout, model_version, confidence from taste_predictions where subject_id = 'adv-g1'`);
    expect(p).toMatchObject({ holdout: true, model_version: "pairwise-logit-1 v1" });
    await expect(sql`update taste_predictions set confidence = 1.4 where subject_id = 'adv-g1'`).rejects.toThrow(/confidence/);
  });

  it("every version gets its parent and a reason, whoever writes it", async () => {
    await sql`insert into taste_profiles (workspace_id, track_id, version, track_active, source, style_brief) values (${ws}, ${brand}, 1, true, 'auto', 'first')`;
    await sql`update taste_profiles set track_active = false where track_id = ${brand}`;
    await sql`insert into taste_profiles (workspace_id, track_id, version, track_active, source, style_brief, change_note) values (${ws}, ${brand}, 2, true, 'edit', 'second', 'Restored version 1')`;
    const rows = await sql<{ version: number; parent_version: number | null; change_reason: string }[]>`
      select p.version, (select q.version from taste_profiles q where q.id = p.parent_id) as parent_version, p.change_reason from taste_profiles p where p.track_id = ${brand} order by p.version`;
    expect(rows).toEqual([{ version: 1, parent_version: null, change_reason: "rebuild" }, { version: 2, parent_version: 1, change_reason: "restore" }]);
    await expect(sql`update taste_profiles set change_reason = 'because' where track_id = ${brand}`).rejects.toThrow(/change_reason/);
  });
});
