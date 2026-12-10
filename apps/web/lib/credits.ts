import "server-only";
import { serviceDb, type TxSql } from "./db";

/** All credit changes go through adjust_credits(), which writes credit_ledger atomically. */
export async function adjustCredits(
  workspaceId: string,
  delta: number,
  reason: string,
  opts: { generationId?: string | null; stripeEventId?: string | null; tx?: TxSql } = {},
): Promise<number> {
  const q = opts.tx ?? serviceDb();
  const [r] = await q<{ balance: number }[]>`
    select adjust_credits(${workspaceId}::uuid, ${delta}::int, ${reason}, ${opts.generationId ?? null}::uuid, ${opts.stripeEventId ?? null}) as balance`;
  return r!.balance;
}

export async function balance(workspaceId: string): Promise<number> {
  const [r] = await serviceDb()<{ credits_balance: number }[]>`select credits_balance from workspaces where id = ${workspaceId}`;
  return r?.credits_balance ?? 0;
}
