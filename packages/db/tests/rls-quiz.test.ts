/**
 * Row Level Security for the quiz and Taste DNA tables (quiz_sessions, quiz_answers,
 * quiz_guess_rounds, taste_codes, taste_code_redemptions).
 * Runs against TEST_DATABASE_URL (defaults to local atelier_test); creates its own users.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withUser } from "../src/index";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/atelier_test";
const sql = createSql(url, { max: 2 });

let alice: string; // took a quiz and claimed it; owns a workspace
let bob: string; // editor in Alice's workspace
let vic: string; // viewer in Alice's workspace
let eve: string; // not a member; redeemed Alice's code
let ws: string;
let eveWs: string;
let claimed: string;
let anonymous: string;
let brandCode: string;
let personalCode: string;
const users: string[] = [];
const sessions: string[] = [];
const tok = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2)}-padding-padding`;

async function createUser(tag: string): Promise<string> {
  const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`rls-quiz-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`}) returning id`;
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
  claimed = (await sql<{ id: string }[]>`insert into quiz_sessions (token, owner_hash, user_id, workspace_id, seed, status, result) values (${tok("c")}, 'h1', ${alice}, ${ws}, 1, 'complete', '{"name":"Quiet Grid"}'::jsonb) returning id`)[0]!.id;
  anonymous = (await sql<{ id: string }[]>`insert into quiz_sessions (token, owner_hash, seed) values (${tok("a")}, 'h2', 2) returning id`)[0]!.id;
  sessions.push(claimed, anonymous);
  await sql`insert into quiz_answers (session_id, idx, left_id, right_id, strategy, predicted, choice) values
    (${claimed}, 0, 'q-001', 'q-002', 'contrast', 'left', 'left'), (${anonymous}, 0, 'q-003', 'q-004', 'contrast', 'left', 'right')`;
  await sql`insert into quiz_guess_rounds (token, target_session_id, guesser_hash, score, total, completed_at) values
    (${tok("g1")}, ${claimed}, 'g', 6, 10, now()), (${tok("g2")}, ${anonymous}, 'g', 3, 10, now())`;
  const brand = (await sql<{ id: string }[]>`select public.default_taste_track(${ws}::uuid) as id`)[0]!.id;
  const personal = (await sql<{ id: string }[]>`insert into taste_tracks (workspace_id, kind, name, owner_user_id) values (${ws}, 'personal', 'Alice', ${alice}) returning id`)[0]!.id;
  brandCode = (await sql<{ id: string }[]>`insert into taste_codes (workspace_id, track_id, created_by, label, code_hash, code_hint) values (${ws}, ${brand}, ${alice}, 'Alice Co', ${tok("hb")}, 'AAAA') returning id`)[0]!.id;
  personalCode = (await sql<{ id: string }[]>`insert into taste_codes (workspace_id, track_id, created_by, label, code_hash, code_hint) values (${ws}, ${personal}, ${alice}, 'Alice', ${tok("hp")}, 'BBBB') returning id`)[0]!.id;
  const copy = (await sql<{ id: string }[]>`insert into taste_tracks (workspace_id, kind, name) values (${eveWs}, 'professional', 'From Alice Co') returning id`)[0]!.id;
  await sql`insert into taste_code_redemptions (code_id, workspace_id, user_id, track_id) values (${brandCode}, ${eveWs}, ${eve}, ${copy})`;
});

afterAll(async () => {
  await sql`delete from quiz_sessions where id = any(${sessions}::uuid[])`;
  await sql`delete from workspaces where owner_id = any(${users}::uuid[])`;
  await sql`delete from auth.users where id = any(${users}::uuid[])`;
  await sql.end();
});

describe("quiz sessions, answers and guesses", () => {
  it("a person reads only the sessions their account has claimed", async () => {
    const mine = await withUser(sql, alice, (tx) => tx<{ id: string }[]>`select id from quiz_sessions where id = any(${sessions}::uuid[])`);
    expect(mine.map((r) => r.id)).toEqual([claimed]);
    for (const other of [bob, vic, eve]) {
      expect(await withUser(sql, other, (tx) => tx`select id from quiz_sessions where id = any(${sessions}::uuid[])`)).toHaveLength(0);
    }
  });

  it("answers and guess rounds follow their session", async () => {
    expect(await withUser(sql, alice, (tx) => tx`select id from quiz_answers where session_id = any(${sessions}::uuid[])`)).toHaveLength(1);
    expect(await withUser(sql, alice, (tx) => tx`select id from quiz_guess_rounds where target_session_id = any(${sessions}::uuid[])`)).toHaveLength(1);
    // A workspace colleague is not the person who took the quiz.
    expect(await withUser(sql, bob, (tx) => tx`select id from quiz_answers where session_id = any(${sessions}::uuid[])`)).toHaveLength(0);
    expect(await withUser(sql, eve, (tx) => tx`select id from quiz_guess_rounds where target_session_id = any(${sessions}::uuid[])`)).toHaveLength(0);
  });

  it("nobody can write through the user role: sessions, answers and guesses are server-written", async () => {
    await expect(withUser(sql, alice, (tx) => tx`insert into quiz_sessions (token, owner_hash, user_id, seed) values (${tok("x")}, 'h', ${alice}, 1)`)).rejects.toThrow();
    await expect(withUser(sql, alice, (tx) => tx`insert into quiz_answers (session_id, idx, left_id, right_id, strategy, predicted) values (${claimed}, 5, 'a', 'b', 'explore', 'left')`)).rejects.toThrow();
    await expect(withUser(sql, alice, (tx) => tx`update quiz_sessions set visibility = 'off' where id = ${claimed}`)).rejects.toThrow();
    await expect(withUser(sql, eve, (tx) => tx`update quiz_sessions set user_id = ${eve} where id = ${anonymous}`)).rejects.toThrow();
    await expect(withUser(sql, alice, (tx) => tx`delete from quiz_answers where session_id = ${claimed}`)).rejects.toThrow();
    await expect(withUser(sql, alice, (tx) => tx`update quiz_guess_rounds set score = 10 where target_session_id = ${claimed}`)).rejects.toThrow();
  });
});

describe("taste codes", () => {
  it("members see their workspace's codes, but a personal profile's code only its owner", async () => {
    const ids = [brandCode, personalCode];
    const seen = async (u: string) => (await withUser(sql, u, (tx) => tx<{ id: string }[]>`select id from taste_codes where id = any(${ids}::uuid[]) order by code_hint`)).map((r) => r.id);
    expect(await seen(alice)).toEqual([brandCode, personalCode]);
    expect(await seen(bob)).toEqual([brandCode]);
    expect(await seen(vic)).toEqual([brandCode]);
    expect(await seen(eve)).toEqual([]);
  });

  it("a redemption is visible to both workspaces involved and to no one else", async () => {
    const seen = async (u: string) => (await withUser(sql, u, (tx) => tx`select id from taste_code_redemptions where code_id = ${brandCode}`)).length;
    expect(await seen(alice)).toBe(1);
    expect(await seen(eve)).toBe(1);
    const mallory = await createUser("mallory");
    expect(await seen(mallory)).toBe(0);
  });

  it("codes and redemptions cannot be created, changed or removed through the user role", async () => {
    const brand = (await sql<{ id: string }[]>`select track_id as id from taste_codes where id = ${brandCode}`)[0]!.id;
    await expect(withUser(sql, alice, (tx) => tx`insert into taste_codes (workspace_id, track_id, label, code_hash, code_hint) values (${ws}, ${brand}, 'x', ${tok("z")}, 'ZZZZ')`)).rejects.toThrow();
    await expect(withUser(sql, alice, (tx) => tx`update taste_codes set revoked_at = null where id = ${brandCode}`)).rejects.toThrow();
    await expect(withUser(sql, eve, (tx) => tx`insert into taste_code_redemptions (code_id, workspace_id, user_id) values (${personalCode}, ${eveWs}, ${eve})`)).rejects.toThrow();
    await expect(withUser(sql, eve, (tx) => tx`delete from taste_code_redemptions where code_id = ${brandCode}`)).rejects.toThrow();
  });
});
