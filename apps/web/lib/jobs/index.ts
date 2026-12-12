import "server-only";
import { serviceDb } from "../db";
import { env } from "../env";
import { inngest } from "@/inngest/client";

export type JobType = "embedAsset" | "analyzeAsset" | "rebuildTaste" | "runGeneration" | "runExport" | "conciergeBuild";

export interface JobPayloads {
  embedAsset: { assetId: string };
  analyzeAsset: { assetId: string };
  rebuildTaste: { workspaceId: string; reason: string; force?: boolean; trackId?: string };
  runGeneration: { generationId: string };
  runExport: { exportId: string };
  conciergeBuild: { workspaceId: string; adminId: string };
}

type Handler<T extends JobType> = (payload: JobPayloads[T], jobId: string) => Promise<void>;
const handlers: Partial<{ [K in JobType]: Handler<K> }> = {};

/** Registered by inngest/functions.ts (imported lazily to avoid cycles). */
export function registerHandler<T extends JobType>(type: T, fn: Handler<T>) {
  (handlers as Record<string, unknown>)[type] = fn;
}

async function ensureHandlers() {
  if (Object.keys(handlers).length === 0) await import("@/inngest/handlers");
}

/**
 * Enqueue a background job. A row in `jobs` tracks progress for the UI in both
 * drivers. With JOBS_DRIVER=inngest the event is sent to Inngest; with
 * `inline` (local dev / tests) it is processed in-process right away.
 */
export async function enqueue<T extends JobType>(type: T, payload: JobPayloads[T], workspaceId: string | null): Promise<string> {
  const sql = serviceDb();
  const [row] = await sql<{ id: string }[]>`
    insert into jobs (workspace_id, type, payload) values (${workspaceId}, ${type}, ${sql.json(payload as never)}) returning id`;
  const jobId = row!.id;
  if (env().jobsDriver === "inngest") {
    await inngest.send({ name: `atelier/${type}`, data: { ...payload, jobId } });
  } else {
    // Fire-and-forget in-process; drain() picks up anything left behind.
    setImmediate(() => {
      void drain();
    });
  }
  return jobId;
}

/** Execute one job row (shared by the inline driver and Inngest functions). */
export async function runJob<T extends JobType>(type: T, payload: JobPayloads[T], jobId: string): Promise<void> {
  await ensureHandlers();
  const sql = serviceDb();
  const fn = handlers[type] as Handler<T> | undefined;
  if (!fn) throw new Error(`no handler for ${type}`);
  await sql`update jobs set status = 'running', attempts = attempts + 1 where id = ${jobId}`;
  try {
    await fn(payload, jobId);
    await sql`update jobs set status = 'done', error = null where id = ${jobId}`;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await sql`update jobs set status = 'failed', error = ${msg.slice(0, 1000)} where id = ${jobId}`;
    throw err;
  }
}

let draining: Promise<void> | null = null;
const MAX_ATTEMPTS = 3;
const CONCURRENCY = 3;

/** Inline driver: claim and run queued jobs until none are left. */
export function drain(): Promise<void> {
  draining ??= (async () => {
    try {
      const sql = serviceDb();
      for (;;) {
        const claimed = await sql<{ id: string; type: JobType; payload: unknown }[]>`
          update jobs set status = 'running', updated_at = now()
          where id in (
            select id from jobs
            where (status = 'queued' or (status = 'failed' and attempts < ${MAX_ATTEMPTS} and updated_at < now() - interval '5 seconds')
              or (status = 'running' and updated_at < now() - interval '10 minutes'))
            order by created_at limit ${CONCURRENCY} for update skip locked)
          returning id, type, payload`;
        if (claimed.length === 0) break;
        await Promise.all(
          claimed.map((j) =>
            runJob(j.type, j.payload as JobPayloads[typeof j.type], j.id).catch((e) => {
              console.error(`[jobs] ${j.type} ${j.id} failed:`, e instanceof Error ? e.message : e);
            }),
          ),
        );
      }
    } finally {
      draining = null;
    }
  })();
  return draining;
}

/** Wait until no queued/running jobs remain for a workspace (tests, seed script). */
export async function waitForIdle(workspaceId?: string, timeoutMs = 120_000): Promise<void> {
  const start = Date.now();
  const sql = serviceDb();
  for (;;) {
    await drain();
    const [r] = workspaceId
      ? await sql<{ n: number }[]>`select count(*)::int as n from jobs where workspace_id = ${workspaceId} and (status in ('queued','running') or (status='failed' and attempts < ${MAX_ATTEMPTS}))`
      : await sql<{ n: number }[]>`select count(*)::int as n from jobs where status in ('queued','running') or (status='failed' and attempts < ${MAX_ATTEMPTS})`;
    if (!r || r.n === 0) return;
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for jobs");
    await new Promise((res) => setTimeout(res, 200));
  }
}
