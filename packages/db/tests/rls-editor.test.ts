/**
 * Row Level Security for the image editor tables (image_versions, edit_messages, protected_layers,
 * edit_treatments): members read, editors write, viewers and outsiders cannot write, outsiders see nothing.
 * Runs against TEST_DATABASE_URL (defaults to local atelier_test); creates its own users.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSql, withUser } from "../src/index";

const url = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/atelier_test";
const sql = createSql(url, { max: 2 });

let alice: string, bob: string, vic: string, eve: string, ws: string, asset: string, edited: string, version: string;
const users: string[] = [];
async function createUser(tag: string): Promise<string> {
  const [u] = await sql<{ id: string }[]>`insert into auth.users (email) values (${`rls-editor-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`}) returning id`;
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
  [alice, bob, vic, eve] = [await createUser("alice"), await createUser("bob"), await createUser("vic"), await createUser("eve")];
  ws = (await sql<{ id: string }[]>`select workspace_id as id from workspace_members where user_id = ${alice} and role = 'owner'`)[0]!.id;
  await sql`insert into workspace_members (workspace_id, user_id, role) values (${ws}, ${bob}, 'editor'), (${ws}, ${vic}, 'viewer')`;
  asset = (await sql<{ id: string }[]>`insert into assets (workspace_id, origin, storage_path, license) values (${ws}, 'upload', 'e/o.png', 'owned') returning id`)[0]!.id;
  edited = (await sql<{ id: string }[]>`insert into assets (workspace_id, origin, storage_path, license) values (${ws}, 'edited', 'e/v.png', 'generated') returning id`)[0]!.id;
  version = (await sql<{ id: string }[]>`insert into image_versions (workspace_id, root_asset_id, asset_id, label) values (${ws}, ${asset}, ${asset}, 'Original') returning id`)[0]!.id;
  await sql`insert into edit_messages (workspace_id, root_asset_id, role, body) values (${ws}, ${asset}, 'user', 'make it warmer')`;
  await sql`insert into protected_layers (workspace_id, root_asset_id, kind, box, layer_path, width, height) values (${ws}, ${asset}, 'product', '{"x":0,"y":0,"w":1,"h":1}', 'e/l.png', 10, 10)`;
  await sql`insert into edit_treatments (workspace_id, name, ops) values (${ws}, 'Soft', '[{"type":"restyle"}]')`;
});

afterAll(async () => {
  await sql`delete from workspaces where owner_id = any(${users}::uuid[])`;
  await sql`delete from auth.users where id = any(${users}::uuid[])`;
  await sql.end();
});

const TABLES = ["image_versions", "edit_messages", "protected_layers", "edit_treatments"] as const;

describe("editor tables", () => {
  it("every table has row level security switched on", async () => {
    const rows = await sql<{ relname: string; relrowsecurity: boolean }[]>`select relname, relrowsecurity from pg_class where relname = any(${[...TABLES]}) and relnamespace = 'public'::regnamespace`;
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  it("members of the workspace read them; an outsider sees nothing", async () => {
    for (const t of TABLES) {
      for (const who of [alice, bob, vic]) expect(await withUser(sql, who, (tx) => tx`select id from ${tx(t)} where workspace_id = ${ws}`), `${t} member`).toHaveLength(1);
      expect(await withUser(sql, eve, (tx) => tx`select id from ${tx(t)} where workspace_id = ${ws}`), `${t} outsider`).toHaveLength(0);
    }
  });

  it("editors add versions, messages and treatments; viewers and outsiders cannot", async () => {
    const add = (who: string) => withUser(sql, who, (tx) => tx`
      insert into image_versions (workspace_id, root_asset_id, asset_id, parent_id, label) values (${ws}, ${asset}, ${edited}, ${version}, 'Edit')
      on conflict (workspace_id, asset_id) do update set label = 'Edit' returning id`);
    expect(await add(bob)).toHaveLength(1);
    expect(await denied(() => add(vic))).toBe(true);
    expect(await denied(() => add(eve))).toBe(true);
    const msg = (who: string) => withUser(sql, who, (tx) => tx`insert into edit_messages (workspace_id, root_asset_id, role, body) values (${ws}, ${asset}, 'user', 'x') returning id`);
    expect(await msg(bob)).toHaveLength(1);
    expect(await denied(() => msg(vic))).toBe(true);
    expect(await denied(() => msg(eve))).toBe(true);
    const treat = (who: string) => withUser(sql, who, (tx) => tx`insert into edit_treatments (workspace_id, name, ops) values (${ws}, 'T', '[]') returning id`);
    expect(await treat(alice)).toHaveLength(1);
    expect(await denied(() => treat(vic))).toBe(true);
    expect(await denied(() => treat(eve))).toBe(true);
  });

  it("viewers and outsiders cannot change or delete: accept, discard, remove a layer, delete a treatment", async () => {
    for (const who of [vic, eve]) {
      expect(await denied(() => withUser(sql, who, (tx) => tx`update image_versions set accepted_at = now() where workspace_id = ${ws} returning id`))).toBe(true);
      expect(await denied(() => withUser(sql, who, (tx) => tx`delete from protected_layers where workspace_id = ${ws} returning id`))).toBe(true);
      expect(await denied(() => withUser(sql, who, (tx) => tx`delete from edit_treatments where workspace_id = ${ws} returning id`))).toBe(true);
      expect(await denied(() => withUser(sql, who, (tx) => tx`delete from edit_messages where workspace_id = ${ws} returning id`))).toBe(true);
    }
    expect(await withUser(sql, bob, (tx) => tx`update image_versions set accepted_at = now() where asset_id = ${edited} returning id`)).toHaveLength(1);
  });

  it("an editor cannot write a row into someone else's workspace", async () => {
    const other = (await sql<{ id: string }[]>`select workspace_id as id from workspace_members where user_id = ${eve} and role = 'owner'`)[0]!.id;
    expect(await denied(() => withUser(sql, bob, (tx) => tx`insert into edit_treatments (workspace_id, name, ops) values (${other}, 'T', '[]') returning id`))).toBe(true);
    expect(await denied(() => withUser(sql, bob, (tx) => tx`update edit_treatments set workspace_id = ${other} where workspace_id = ${ws} returning id`))).toBe(true);
  });

  it("anonymous requests see nothing: the anon role has no privilege on these tables", async () => {
    for (const t of TABLES) {
      const read = () => sql.begin(async (tx) => {
        await tx`set local role anon`;
        return tx`select 1 from ${tx(t)}`;
      });
      expect(await denied(read), t).toBe(true);
    }
  });
});
