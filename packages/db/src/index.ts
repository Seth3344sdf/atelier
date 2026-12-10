import postgres from "postgres";

export type Sql = postgres.Sql;
export type TxSql = postgres.TransactionSql;

export function createSql(url: string, opts: { max?: number } = {}): Sql {
  return postgres(url, {
    max: opts.max ?? 10,
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: () => {},
    // pgvector values arrive as text "[0.1,0.2,...]"; parsed on demand.
    types: {},
    prepare: !/pooler\.supabase\.com:6543/.test(url),
  });
}

/**
 * Run `fn` as an authenticated user with Row Level Security enforced:
 * SET LOCAL ROLE authenticated + request.jwt.claims (the same mechanism
 * PostgREST/Supabase uses), inside a single transaction.
 */
export async function withUser<T>(
  sql: Sql,
  userId: string,
  fn: (tx: TxSql) => Promise<T>,
): Promise<T> {
  const claims = JSON.stringify({ sub: userId, role: "authenticated" });
  return (await sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${claims}, true)`;
    await tx`set local role authenticated`;
    return fn(tx);
  })) as T;
}

/** Format a JS number[] as a pgvector literal. */
export function toVector(v: number[]): string {
  return `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(6) : "0")).join(",")}]`;
}

export function parseVector(v: string | null | undefined): number[] | null {
  if (!v) return null;
  return v
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map(Number);
}
