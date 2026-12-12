/**
 * Row Level Security for the creative-boards tables (private boards, board_folders, board_favourites,
 * board_comments, board_votes, board_dismissals).
 * Runs against TEST_DATABASE_URL (defaults to local atelier_test); creates its own users.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withUser } from "../src/index";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/atelier_test";
const sql = createSql(url, { max: 2 });

let alice: string; // owner
let bob: string; // editor
let vic: string; // viewer
let eve: string; // outsider
let ws: string;
let shared: string;
let priv: string; // Alice's private board
let asset: string;
let folder: string;
const users: string[] = [];

async function createUser(tag: string): Promise<string> {
  const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`rls-boards-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`}) returning id`;
  users.push(u!.id);
  return u!.id;
}
const denied = async (fn: () => Promise<unknown>) => {
  try {
    const r = await fn();
    return Array.isArray(r) && r.length === 0;
  } catch {
    return true;
  }
};

beforeAll(async () => {
  alice = await createUser("alice");
  bob = await createUser("bob");
  vic = await createUser("vic");
  eve = await createUser("eve");
  ws = (await sql<{ id: string }[]>`select workspace_id as id from workspace_members where user_id = ${alice} and role = 'owner'`)[0]!.id;
  await sql`insert into workspace_members (workspace_id, user_id, role) values (${ws}, ${bob}, 'editor'), (${ws}, ${vic}, 'viewer')`;
  shared = (await sql<{ id: string }[]>`insert into boards (workspace_id, name, created_by) values (${ws}, 'Shared', ${alice}) returning id`)[0]!.id;
  priv = (await sql<{ id: string }[]>`insert into boards (workspace_id, name, created_by, visibility) values (${ws}, 'Private', ${alice}, 'private') returning id`)[0]!.id;
  asset = (await sql<{ id: string }[]>`insert into assets (workspace_id, origin, storage_path, license) values (${ws}, 'upload', 'x/y.jpg', 'owned') returning id`)[0]!.id;
  await sql`insert into board_items (board_id, asset_id, kind, shape_id) values (${shared}, ${asset}, 'image', 'shape:a'), (${priv}, ${asset}, 'image', 'shape:b')`;
  folder = (await sql<{ id: string }[]>`insert into board_folders (workspace_id, name, created_by) values (${ws}, 'Clients', ${alice}) returning id`)[0]!.id;
  await sql`insert into board_comments (board_id, author_id, body) values (${priv}, ${alice}, 'private note')`;
});

afterAll(async () => {
  await sql`delete from workspaces where owner_id = any(${users}::uuid[])`;
  await sql`delete from auth.users where id = any(${users}::uuid[])`;
  await sql.end();
});

describe("private boards", () => {
  it("are visible to their creator only, items and comments included", async () => {
    expect(await withUser(sql, alice, (tx) => tx`select id from boards where id = ${priv}`)).toHaveLength(1);
    for (const other of [bob, vic, eve]) {
      expect(await withUser(sql, other, (tx) => tx`select id from boards where id = ${priv}`)).toHaveLength(0);
      expect(await withUser(sql, other, (tx) => tx`select id from board_items where board_id = ${priv}`)).toHaveLength(0);
      expect(await withUser(sql, other, (tx) => tx`select id from board_comments where board_id = ${priv}`)).toHaveLength(0);
    }
    expect(await withUser(sql, alice, (tx) => tx`select id from board_items where board_id = ${priv}`)).toHaveLength(1);
  });
  it("cannot be changed, taken over or written into by another editor", async () => {
    expect(await denied(() => withUser(sql, bob, (tx) => tx`update boards set name = 'mine now' where id = ${priv} returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, bob, (tx) => tx`delete from boards where id = ${priv} returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, bob, (tx) => tx`insert into board_items (board_id, kind, shape_id) values (${priv}, 'note', 'shape:x') returning id`))).toBe(true);
    // An editor cannot make someone else's shared board private to themselves or to its creator.
    expect(await denied(() => withUser(sql, bob, (tx) => tx`update boards set visibility = 'private' where id = ${shared} returning id`))).toBe(true);
    expect((await sql<{ name: string }[]>`select name from boards where id = ${priv}`)[0]!.name).toBe("Private");
  });
  it("shared boards stay visible to members and hidden from outsiders", async () => {
    for (const m of [alice, bob, vic]) expect(await withUser(sql, m, (tx) => tx`select id from boards where id = ${shared}`)).toHaveLength(1);
    expect(await withUser(sql, eve, (tx) => tx`select id from boards where id = ${shared}`)).toHaveLength(0);
  });
});

describe("folders and favourites", () => {
  it("folders: members read, editors write, outsiders see nothing", async () => {
    expect(await withUser(sql, vic, (tx) => tx`select id from board_folders where id = ${folder}`)).toHaveLength(1);
    expect(await withUser(sql, eve, (tx) => tx`select id from board_folders where id = ${folder}`)).toHaveLength(0);
    expect(await denied(() => withUser(sql, vic, (tx) => tx`insert into board_folders (workspace_id, name) values (${ws}, 'no') returning id`))).toBe(true);
    expect(await withUser(sql, bob, (tx) => tx`insert into board_folders (workspace_id, name, parent_id) values (${ws}, 'Nested', ${folder}) returning id`)).toHaveLength(1);
  });
  it("favourites are per user and only for boards the user can see", async () => {
    await withUser(sql, vic, (tx) => tx`insert into board_favourites (board_id, user_id) values (${shared}, ${vic})`);
    expect(await withUser(sql, vic, (tx) => tx`select board_id from board_favourites`)).toHaveLength(1);
    expect(await withUser(sql, bob, (tx) => tx`select board_id from board_favourites`)).toHaveLength(0);
    expect(await denied(() => withUser(sql, bob, (tx) => tx`insert into board_favourites (board_id, user_id) values (${priv}, ${bob}) returning board_id`))).toBe(true);
    expect(await denied(() => withUser(sql, bob, (tx) => tx`insert into board_favourites (board_id, user_id) values (${shared}, ${vic}) returning board_id`))).toBe(true);
    expect(await denied(() => withUser(sql, eve, (tx) => tx`insert into board_favourites (board_id, user_id) values (${shared}, ${eve}) returning board_id`))).toBe(true);
  });
});

describe("comments and votes", () => {
  it("any member comments as themselves; outsiders cannot read or write", async () => {
    const [c] = await withUser(sql, vic, (tx) => tx<{ id: string }[]>`insert into board_comments (board_id, asset_id, author_id, body) values (${shared}, ${asset}, ${vic}, 'love this') returning id`);
    expect(c).toBeTruthy();
    expect(await denied(() => withUser(sql, vic, (tx) => tx`insert into board_comments (board_id, author_id, body) values (${shared}, ${bob}, 'forged') returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, eve, (tx) => tx`insert into board_comments (board_id, author_id, body) values (${shared}, ${eve}, 'hi') returning id`))).toBe(true);
    expect(await withUser(sql, eve, (tx) => tx`select id from board_comments where board_id = ${shared}`)).toHaveLength(0);
    // Editors resolve; a viewer cannot delete someone else's comment.
    expect(await withUser(sql, bob, (tx) => tx`update board_comments set resolved_at = now(), resolved_by = ${bob} where id = ${c!.id} returning id`)).toHaveLength(1);
    const [b] = await withUser(sql, bob, (tx) => tx<{ id: string }[]>`insert into board_comments (board_id, author_id, body) values (${shared}, ${bob}, 'reply') returning id`);
    expect(await denied(() => withUser(sql, vic, (tx) => tx`delete from board_comments where id = ${b!.id} returning id`))).toBe(true);
  });
  it("one vote per member per image, cast only as yourself", async () => {
    await withUser(sql, vic, (tx) => tx`insert into board_votes (board_id, asset_id, user_id) values (${shared}, ${asset}, ${vic})`);
    await withUser(sql, bob, (tx) => tx`insert into board_votes (board_id, asset_id, user_id) values (${shared}, ${asset}, ${bob})`);
    expect(await denied(() => withUser(sql, vic, (tx) => tx`insert into board_votes (board_id, asset_id, user_id) values (${shared}, ${asset}, ${vic}) returning user_id`))).toBe(true);
    expect(await denied(() => withUser(sql, vic, (tx) => tx`insert into board_votes (board_id, asset_id, user_id) values (${shared}, ${asset}, ${alice}) returning user_id`))).toBe(true);
    expect(await denied(() => withUser(sql, eve, (tx) => tx`insert into board_votes (board_id, asset_id, user_id) values (${shared}, ${asset}, ${eve}) returning user_id`))).toBe(true);
    expect(await withUser(sql, alice, (tx) => tx`select user_id from board_votes where board_id = ${shared}`)).toHaveLength(2);
    expect(await denied(() => withUser(sql, vic, (tx) => tx`delete from board_votes where user_id = ${bob} returning user_id`))).toBe(true);
  });
});

describe("dismissed suggestions", () => {
  it("editors dismiss; viewers and outsiders cannot", async () => {
    expect(await withUser(sql, bob, (tx) => tx`insert into board_dismissals (board_id, asset_id, user_id) values (${shared}, ${asset}, ${bob}) returning id`)).toHaveLength(1);
    expect(await withUser(sql, bob, (tx) => tx`insert into board_dismissals (board_id, external_key, user_id) values (${shared}, 'openverse:abc', ${bob}) returning id`)).toHaveLength(1);
    expect(await denied(() => withUser(sql, vic, (tx) => tx`insert into board_dismissals (board_id, external_key, user_id) values (${shared}, 'openverse:v', ${vic}) returning id`))).toBe(true);
    expect(await withUser(sql, vic, (tx) => tx`select id from board_dismissals where board_id = ${shared}`)).toHaveLength(2);
    expect(await withUser(sql, eve, (tx) => tx`select id from board_dismissals where board_id = ${shared}`)).toHaveLength(0);
  });
});
