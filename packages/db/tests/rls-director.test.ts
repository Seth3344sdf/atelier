/**
 * Row Level Security for the creative director tables (director_briefs, director_directions,
 * director_documents, director_predictions).
 * Runs against TEST_DATABASE_URL (defaults to local atelier_test); creates its own users.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withUser } from "../src/index";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/atelier_test";
const sql = createSql(url, { max: 2 });

let alice: string; // owner
let bob: string; // editor
let vic: string; // viewer
let eve: string; // outsider, owner of her own workspace
let ws: string;
let eveWs: string;
let brief: string;
let direction: string;
let doc: string;
let prediction: string;
let asset: string;
let eveAsset: string;
let eveCampaign: string;
let eveBrief: string;
const users: string[] = [];

async function createUser(tag: string): Promise<string> {
  const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`rls-director-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`}) returning id`;
  users.push(u!.id);
  return u!.id;
}
const wsOf = async (user: string) => (await sql<{ id: string }[]>`select workspace_id as id from workspace_members where user_id = ${user} and role = 'owner'`)[0]!.id;
const denied = async (fn: () => Promise<unknown>) => {
  try {
    const r = await fn();
    return Array.isArray(r) && r.length === 0;
  } catch {
    return true;
  }
};
const content = JSON.stringify({ name: "Home ground" });

beforeAll(async () => {
  alice = await createUser("alice");
  bob = await createUser("bob");
  vic = await createUser("vic");
  eve = await createUser("eve");
  ws = await wsOf(alice);
  eveWs = await wsOf(eve);
  await sql`insert into workspace_members (workspace_id, user_id, role) values (${ws}, ${bob}, 'editor'), (${ws}, ${vic}, 'viewer')`;
  asset = (await sql<{ id: string }[]>`insert into assets (workspace_id, origin, storage_path, license) values (${ws}, 'upload', 'x/d.jpg', 'owned') returning id`)[0]!.id;
  eveAsset = (await sql<{ id: string }[]>`insert into assets (workspace_id, origin, storage_path, license) values (${eveWs}, 'upload', 'x/e.jpg', 'owned') returning id`)[0]!.id;
  eveCampaign = (await sql<{ id: string }[]>`insert into campaigns (workspace_id, name) values (${eveWs}, 'Eve campaign') returning id`)[0]!.id;
  brief = (await sql<{ id: string }[]>`insert into director_briefs (workspace_id, brief, created_by) values (${ws}, 'A winter launch', ${alice}) returning id`)[0]!.id;
  eveBrief = (await sql<{ id: string }[]>`insert into director_briefs (workspace_id, brief, created_by) values (${eveWs}, 'Eve private brief', ${eve}) returning id`)[0]!.id;
  direction = (await sql<{ id: string }[]>`insert into director_directions (brief_id, workspace_id, kind, source, content) values (${brief}, ${ws}, 'aligned', 'local', ${content}::jsonb) returning id`)[0]!.id;
  doc = (await sql<{ id: string }[]>`insert into director_documents (workspace_id, kind, direction_id, title, source, content) values (${ws}, 'shoot_brief', ${direction}, 'Brief', 'local', '{}'::jsonb) returning id`)[0]!.id;
  prediction = (await sql<{ id: string }[]>`insert into director_predictions (workspace_id, asset_id, risk, reason) values (${ws}, ${asset}, 'high', 'similar ones were rejected') returning id`)[0]!.id;
});

afterAll(async () => {
  await sql`delete from workspaces where owner_id = any(${users}::uuid[])`;
  await sql`delete from auth.users where id = any(${users}::uuid[])`;
  await sql.end();
});

describe("director tables: reading", () => {
  it("members of the workspace read everything, viewers included", async () => {
    for (const who of [alice, bob, vic]) {
      expect(await withUser(sql, who, (tx) => tx`select id from director_briefs where id = ${brief}`)).toHaveLength(1);
      expect(await withUser(sql, who, (tx) => tx`select id from director_directions where id = ${direction}`)).toHaveLength(1);
      expect(await withUser(sql, who, (tx) => tx`select id from director_documents where id = ${doc}`)).toHaveLength(1);
      expect(await withUser(sql, who, (tx) => tx`select id from director_predictions where id = ${prediction}`)).toHaveLength(1);
    }
  });
  it("an outsider sees none of it", async () => {
    expect(await withUser(sql, eve, (tx) => tx`select id from director_briefs where workspace_id = ${ws}`)).toHaveLength(0);
    expect(await withUser(sql, eve, (tx) => tx`select id from director_directions where workspace_id = ${ws}`)).toHaveLength(0);
    expect(await withUser(sql, eve, (tx) => tx`select id from director_documents where workspace_id = ${ws}`)).toHaveLength(0);
    expect(await withUser(sql, eve, (tx) => tx`select id from director_predictions where workspace_id = ${ws}`)).toHaveLength(0);
  });
});

describe("director tables: writing", () => {
  it("an editor writes a brief, a direction, a document and a prediction", async () => {
    const [b] = await withUser(sql, bob, (tx) => tx<{ id: string }[]>`insert into director_briefs (workspace_id, brief, created_by) values (${ws}, 'Spring range', ${bob}) returning id`);
    expect(b).toBeTruthy();
    expect(await withUser(sql, bob, (tx) => tx`insert into director_directions (brief_id, workspace_id, kind, source, content) values (${b!.id}, ${ws}, 'variation', 'local', ${content}::jsonb) returning id`)).toHaveLength(1);
    expect(await withUser(sql, bob, (tx) => tx`insert into director_documents (workspace_id, kind, title, source, content) values (${ws}, 'set_review', 'Reviewed', 'local', '{}'::jsonb) returning id`)).toHaveLength(1);
    expect(await withUser(sql, bob, (tx) => tx`insert into director_predictions (workspace_id, asset_id, reason) values (${ws}, ${asset}, 'not enough history') returning id`)).toHaveLength(1);
    expect(await withUser(sql, bob, (tx) => tx`update director_directions set recommended = true where id = ${direction} returning id`)).toHaveLength(1);
  });
  it("a viewer cannot write, change or delete anything", async () => {
    expect(await denied(() => withUser(sql, vic, (tx) => tx`insert into director_briefs (workspace_id, brief) values (${ws}, 'Viewer brief') returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, vic, (tx) => tx`insert into director_directions (brief_id, workspace_id, kind, source, content) values (${brief}, ${ws}, 'aligned', 'local', ${content}::jsonb) returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, vic, (tx) => tx`insert into director_predictions (workspace_id, asset_id, reason) values (${ws}, ${asset}, 'x') returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, vic, (tx) => tx`update director_documents set title = 'changed' where id = ${doc} returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, vic, (tx) => tx`delete from director_briefs where id = ${brief} returning id`))).toBe(true);
  });
  it("an outsider cannot write into the workspace, or change or delete its rows", async () => {
    expect(await denied(() => withUser(sql, eve, (tx) => tx`insert into director_briefs (workspace_id, brief) values (${ws}, 'Intruder brief') returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, eve, (tx) => tx`update director_predictions set outcome = 'approved' where id = ${prediction} returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, eve, (tx) => tx`delete from director_documents where id = ${doc} returning id`))).toBe(true);
    expect((await sql`select id from director_documents where id = ${doc}`)).toHaveLength(1);
  });
  it("rows cannot point across workspaces: a direction under another workspace's brief, a document on another's campaign, a prediction on another's image", async () => {
    expect(await denied(() => withUser(sql, bob, (tx) => tx`insert into director_directions (brief_id, workspace_id, kind, source, content) values (${eveBrief}, ${ws}, 'aligned', 'local', ${content}::jsonb) returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, bob, (tx) => tx`insert into director_documents (workspace_id, kind, campaign_id, title, source, content) values (${ws}, 'strategy', ${eveCampaign}, 'x', 'local', '{}'::jsonb) returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, bob, (tx) => tx`insert into director_predictions (workspace_id, asset_id, reason) values (${ws}, ${eveAsset}, 'x') returning id`))).toBe(true);
  });
  it("deleting a brief removes its directions", async () => {
    const [b] = await withUser(sql, alice, (tx) => tx<{ id: string }[]>`insert into director_briefs (workspace_id, brief) values (${ws}, 'Temporary brief') returning id`);
    await withUser(sql, alice, (tx) => tx`insert into director_directions (brief_id, workspace_id, kind, source, content) values (${b!.id}, ${ws}, 'aligned', 'local', ${content}::jsonb)`);
    await withUser(sql, alice, (tx) => tx`delete from director_briefs where id = ${b!.id}`);
    expect(await sql`select id from director_directions where brief_id = ${b!.id}`).toHaveLength(0);
  });
});
