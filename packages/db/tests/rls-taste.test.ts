/**
 * Row Level Security for the taste core tables (taste_tracks, taste_profiles by track,
 * taste_signals, taste_predictions) and boards.exclude_from_taste.
 * Runs against TEST_DATABASE_URL (defaults to local atelier_test); creates its own users.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withUser } from "../src/index";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/atelier_test";
const sql = createSql(url, { max: 2 });

let alice: string; // owner of the workspace
let bob: string; // editor in Alice's workspace
let vic: string; // viewer in Alice's workspace
let eve: string; // not a member
let ws: string;
let eveWs: string;
let brand: string;
let alicePersonal: string;
let client: string;
let asset: string;
const users: string[] = [];

async function createUser(tag: string): Promise<string> {
  const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`rls-taste-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`}) returning id`;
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
  eveWs = await wsOf(eve);
  await sql`insert into workspace_members (workspace_id, user_id, role) values (${ws}, ${bob}, 'editor'), (${ws}, ${vic}, 'viewer')`;
  brand = (await sql<{ id: string }[]>`select public.default_taste_track(${ws}::uuid) as id`)[0]!.id;
  alicePersonal = (await withUser(sql, alice, (tx) => tx<{ id: string }[]>`
    insert into taste_tracks (workspace_id, kind, name, owner_user_id) values (${ws}, 'personal', 'Alice', ${alice}) returning id`))[0]!.id;
  client = (await withUser(sql, bob, (tx) => tx<{ id: string }[]>`
    insert into taste_tracks (workspace_id, kind, name) values (${ws}, 'client', 'Client') returning id`))[0]!.id;
  asset = (await sql<{ id: string }[]>`insert into assets (workspace_id, created_by, origin, storage_path, license) values (${ws}, ${alice}, 'upload', 'rls-taste/1.png', 'owned') returning id`)[0]!.id;
  await sql`insert into taste_profiles (workspace_id, track_id, version, track_active, style_brief) values
    (${ws}, ${brand}, 1, true, 'brand brief'), (${ws}, ${alicePersonal}, 1, true, 'alice private brief'), (${ws}, ${client}, 1, true, 'client brief')`;
  await sql`insert into taste_signals (workspace_id, track_id, asset_id, user_id, kind, region, aspects) values
    (${ws}, ${alicePersonal}, ${asset}, ${alice}, 'region_like', '{"x":0.1,"y":0.1,"w":0.3,"h":0.3}'::jsonb, '{light}'),
    (${ws}, ${client}, ${asset}, ${bob}, 'export', null, '{}')`;
  await sql`insert into taste_predictions (workspace_id, track_id, context, subject_id, candidates, predicted_id) values
    (${ws}, ${brand}, 'draft_rank', 'g1', '["a","b"]'::jsonb, 'a'), (${ws}, ${alicePersonal}, 'draft_rank', 'g2', '["a","b"]'::jsonb, 'a')`;
});

afterAll(async () => {
  await sql`delete from workspaces where owner_id = any(${users}::uuid[])`;
  await sql`delete from auth.users where id = any(${users}::uuid[])`;
  await sql.end();
});

describe("taste_tracks", () => {
  it("members see shared tracks; a personal track only its owner; outsiders nothing", async () => {
    const names = async (user: string) => (await withUser(sql, user, (tx) => tx<{ name: string }[]>`select name from taste_tracks where workspace_id = ${ws} order by name`)).map((r) => r.name);
    expect(await names(alice)).toEqual(["Alice", "Brand", "Client"]);
    expect(await names(bob)).toEqual(["Brand", "Client"]);
    expect(await names(vic)).toEqual(["Brand", "Client"]);
    expect(await names(eve)).toEqual([]);
  });

  it("editors create tracks in their workspace only; nobody creates a personal track for someone else, or a second default", async () => {
    await expect(withUser(sql, vic, (tx) => tx`insert into taste_tracks (workspace_id, kind, name) values (${ws}, 'client', 'Viewer made')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, eve, (tx) => tx`insert into taste_tracks (workspace_id, kind, name) values (${ws}, 'client', 'Outsider made')`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, bob, (tx) => tx`insert into taste_tracks (workspace_id, kind, name, owner_user_id) values (${ws}, 'personal', 'For Alice', ${alice})`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, bob, (tx) => tx`insert into taste_tracks (workspace_id, kind, name, is_default) values (${ws}, 'brand', 'Second default', true)`)).rejects.toThrow(/row-level security|duplicate key/);
    await expect(sql`insert into taste_tracks (workspace_id, kind, name) values (${ws}, 'personal', 'No owner')`).rejects.toThrow(/taste_tracks_personal_owner/);
    await expect(sql`insert into taste_tracks (workspace_id, kind, name, is_default) values (${eveWs}, 'client', 'Default client', true)`).rejects.toThrow(/taste_tracks_default_is_brand|duplicate key/);
  });

  it("another member cannot rename, lock or delete a personal track; viewers cannot change shared ones", async () => {
    const touched = async (user: string, id: string) => (await withUser(sql, user, (tx) => tx`update taste_tracks set name = 'Hijacked' where id = ${id} returning id`)).length;
    expect(await touched(bob, alicePersonal)).toBe(0);
    expect(await touched(vic, client)).toBe(0);
    expect(await touched(eve, brand)).toBe(0);
    expect((await withUser(sql, bob, (tx) => tx`delete from taste_tracks where id = ${alicePersonal} returning id`)).length).toBe(0);
    expect((await withUser(sql, bob, (tx) => tx`delete from taste_tracks where id = ${brand} returning id`)).length).toBe(0); // the default cannot be deleted through RLS
    expect((await withUser(sql, bob, (tx) => tx`update taste_tracks set locks = '{"dimensions":["color"]}'::jsonb where id = ${client} returning id`)).length).toBe(1);
    // Privileged columns are not writable by users at all.
    await expect(withUser(sql, alice, (tx) => tx`update taste_tracks set is_default = true where id = ${client}`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`update taste_tracks set owner_user_id = ${bob}, kind = 'personal' where id = ${client}`)).rejects.toThrow(/permission denied/);
  });
});

describe("taste_profiles by track", () => {
  it("a personal track's versions are visible only to its owner", async () => {
    const briefs = async (user: string) => (await withUser(sql, user, (tx) => tx<{ style_brief: string }[]>`select style_brief from taste_profiles where workspace_id = ${ws} order by style_brief`)).map((r) => r.style_brief);
    expect(await briefs(alice)).toEqual(["alice private brief", "brand brief", "client brief"]);
    expect(await briefs(bob)).toEqual(["brand brief", "client brief"]);
    expect(await briefs(eve)).toEqual([]);
  });

  it("nobody can add a version to a track they cannot see, or to another workspace's track", async () => {
    await expect(withUser(sql, bob, (tx) => tx`insert into taste_profiles (workspace_id, track_id, version, track_active) values (${ws}, ${alicePersonal}, 2, false)`)).rejects.toThrow(/row-level security/);
    await expect(withUser(sql, eve, (tx) => tx`insert into taste_profiles (workspace_id, track_id, version, track_active) values (${eveWs}, ${brand}, 2, false)`)).rejects.toThrow(/another workspace|row-level security/);
    await expect(withUser(sql, vic, (tx) => tx`insert into taste_profiles (workspace_id, version) values (${ws}, 7)`)).rejects.toThrow(/row-level security/);
  });
});

describe("taste_signals", () => {
  it("signals of a personal track stay with its owner; outsiders see none", async () => {
    const kinds = async (user: string) => (await withUser(sql, user, (tx) => tx<{ kind: string }[]>`select kind from taste_signals where workspace_id = ${ws} order by kind`)).map((r) => r.kind);
    expect(await kinds(alice)).toEqual(["export", "region_like", "upload"]);
    expect(await kinds(bob)).toEqual(["export", "upload"]);
    expect(await kinds(eve)).toEqual([]);
  });

  it("editors add signals as themselves, to tracks they can see; viewers and outsiders cannot", async () => {
    const add = (user: string, as: string, track: string) => withUser(sql, user, (tx) =>
      tx`insert into taste_signals (workspace_id, track_id, asset_id, user_id, kind) values (${ws}, ${track}, ${asset}, ${as}, 'export')`);
    await expect(add(bob, bob, client)).resolves.toBeTruthy();
    await expect(add(bob, alice, client)).rejects.toThrow(/row-level security/); // not as someone else
    await expect(add(bob, bob, alicePersonal)).rejects.toThrow(/row-level security/); // not into a track he cannot see
    await expect(add(vic, vic, client)).rejects.toThrow(/row-level security/);
    await expect(add(eve, eve, brand)).rejects.toThrow(/row-level security/);
    // A signal with no track goes to the workspace's default track.
    const [row] = await withUser(sql, bob, (tx) => tx<{ track_id: string }[]>`
      insert into taste_signals (workspace_id, asset_id, user_id, kind) values (${ws}, ${asset}, ${bob}, 'export') returning track_id`);
    expect(row!.track_id).toBe(brand);
    // Signals cannot be edited, and cannot be deleted by people who cannot see their track.
    await expect(withUser(sql, alice, (tx) => tx`update taste_signals set kind = 'favourite' where workspace_id = ${ws}`)).rejects.toThrow(/permission denied/);
    expect((await withUser(sql, bob, (tx) => tx`delete from taste_signals where track_id = ${alicePersonal} returning id`)).length).toBe(0);
    expect((await withUser(sql, vic, (tx) => tx`delete from taste_signals where track_id = ${client} returning id`)).length).toBe(0);
  });

  it("a region signal must carry its box, and only a region signal may", async () => {
    await expect(sql`insert into taste_signals (workspace_id, track_id, asset_id, kind) values (${ws}, ${brand}, ${asset}, 'region_like')`).rejects.toThrow(/taste_signals_region/);
    await expect(sql`insert into taste_signals (workspace_id, track_id, asset_id, kind, region) values (${ws}, ${brand}, ${asset}, 'export', '{"x":0,"y":0,"w":1,"h":1}'::jsonb)`).rejects.toThrow(/taste_signals_region/);
  });

  it("a rating written through RLS reaches the ledger, and the ledger functions are not callable by users", async () => {
    await withUser(sql, bob, (tx) => tx`insert into taste_feedback (workspace_id, asset_id, user_id, rating, reason) values (${ws}, ${asset}, ${bob}, 'rejected', 'flat')`);
    const [s] = await sql<{ kind: string; track_id: string; note: string }[]>`select kind, track_id, note from taste_signals where asset_id = ${asset} and kind = 'reject'`;
    expect(s).toEqual({ kind: "reject", track_id: brand, note: "flat" });
    await expect(withUser(sql, eve, (tx) => tx`select public.record_taste_signal(${ws}::uuid, null, ${asset}::uuid, ${eve}::uuid, 'favourite', 'forged')`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, eve, (tx) => tx`select public.default_taste_track(${ws}::uuid)`)).rejects.toThrow(/permission denied/);
  });
});

describe("taste_predictions", () => {
  it("are readable per visible track and writable by the server only", async () => {
    const subjects = async (user: string) => (await withUser(sql, user, (tx) => tx<{ subject_id: string }[]>`select subject_id from taste_predictions where workspace_id = ${ws} order by subject_id`)).map((r) => r.subject_id);
    expect(await subjects(alice)).toEqual(["g1", "g2"]);
    expect(await subjects(bob)).toEqual(["g1"]);
    expect(await subjects(eve)).toEqual([]);
    await expect(withUser(sql, alice, (tx) => tx`insert into taste_predictions (workspace_id, track_id, context, subject_id, predicted_id) values (${ws}, ${brand}, 'draft_rank', 'forged', 'a')`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`update taste_predictions set correct = true, chosen_id = 'a' where workspace_id = ${ws}`)).rejects.toThrow(/permission denied/);
    await expect(withUser(sql, alice, (tx) => tx`delete from taste_predictions where workspace_id = ${ws}`)).rejects.toThrow(/permission denied/);
  });
});

describe("boards.exclude_from_taste", () => {
  it("editors can switch it for their workspace's boards; viewers and outsiders cannot", async () => {
    const [b] = await sql<{ id: string }[]>`insert into boards (workspace_id, name) values (${ws}, 'RLS taste board') returning id`;
    const flip = async (user: string) => (await withUser(sql, user, (tx) => tx`update boards set exclude_from_taste = true where id = ${b!.id} returning id`)).length;
    expect(await flip(eve)).toBe(0);
    expect(await flip(vic)).toBe(0);
    expect(await flip(bob)).toBe(1);
    const [row] = await sql<{ exclude_from_taste: boolean }[]>`select exclude_from_taste from boards where id = ${b!.id}`;
    expect(row!.exclude_from_taste).toBe(true);
  });
});
