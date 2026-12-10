import "server-only";
import { createSql, withUser, type Sql, type TxSql } from "@atelier/db";
import { env } from "./env";

const g = globalThis as unknown as { __atelierSql?: Sql };

/**
 * Service connection (bypasses RLS). Use ONLY for trusted server work: jobs,
 * webhooks, admin actions, and writes that must be atomic with credits.
 */
export function serviceDb(): Sql {
  if (!g.__atelierSql) g.__atelierSql = createSql(env().DATABASE_URL, { max: 10 });
  return g.__atelierSql;
}

/** Run queries as the signed-in user with Row Level Security enforced. */
export function asUser<T>(userId: string, fn: (tx: TxSql) => Promise<T>): Promise<T> {
  return withUser(serviceDb(), userId, fn);
}

export type { Sql, TxSql };
export { toVector, parseVector } from "@atelier/db";
