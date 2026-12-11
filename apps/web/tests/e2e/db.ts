import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

/** DATABASE_URL from the environment or apps/web/.env.local (e2e runs against the local stack). */
export function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = fileURLToPath(new URL("../../.env.local", import.meta.url));
  if (existsSync(file)) {
    const m = readFileSync(file, "utf8").match(/^DATABASE_URL=(.+)$/m);
    if (m) return m[1]!.trim();
  }
  return "postgres://postgres:postgres@localhost:5432/atelier";
}

let client: postgres.Sql | null = null;
/** Direct DB access for assertions the UI doesn't expose (licences, strikes). */
export function db(): postgres.Sql {
  client ??= postgres(databaseUrl(), { max: 2 });
  return client;
}
