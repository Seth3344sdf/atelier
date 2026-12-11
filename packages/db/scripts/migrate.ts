/**
 * Applies SQL migrations in order. On plain Postgres (no `auth` schema, i.e.
 * not Supabase) it first applies the local compatibility shim.
 *   DATABASE_URL=... tsx scripts/migrate.ts [--reset] [--seed]
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "supabase");
const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/atelier";
const reset = process.argv.includes("--reset");
const seed = process.argv.includes("--seed");

async function main() {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    if (reset) {
      await sql.unsafe(`
        drop schema if exists public cascade; create schema public;
        drop schema if exists atelier_meta cascade;
        do $$ begin
          if exists (select 1 from information_schema.tables where table_schema='auth' and table_name='dev_magic_links') then
            drop schema auth cascade;
          end if;
        end $$;`);
    }
    const [authRow] = await sql<{ has_auth: boolean }[]>`
      select exists (select 1 from information_schema.schemata where schema_name = 'auth') as has_auth`;
    const [shimRow] = await sql<{ is_shim: boolean }[]>`
      select exists (select 1 from information_schema.tables where table_schema='auth' and table_name='dev_magic_links') as is_shim`;
    const has_auth = authRow?.has_auth ?? false;
    const is_shim = shimRow?.is_shim ?? false;
    if (!has_auth || is_shim) {
      await sql.unsafe(readFileSync(join(root, "local-shim.sql"), "utf8"));
      console.log("applied local-shim.sql (plain Postgres mode)");
    }
    await sql.unsafe(`create schema if not exists atelier_meta;
      create table if not exists atelier_meta.migrations (name text primary key, applied_at timestamptz not null default now());`);
    const applied = new Set(
      (await sql<{ name: string }[]>`select name from atelier_meta.migrations`).map((r) => r.name),
    );
    const files = readdirSync(join(root, "migrations")).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files) {
      if (applied.has(f)) continue;
      const body = readFileSync(join(root, "migrations", f), "utf8");
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx`insert into atelier_meta.migrations (name) values (${f})`;
      });
      console.log(`applied ${f}`);
    }
    if (seed) {
      await sql.unsafe(readFileSync(join(root, "seed.sql"), "utf8"));
      console.log("applied seed.sql");
    }
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
