/**
 * Background worker for deployments without Inngest (JOBS_DRIVER=inline).
 *
 * The web process already runs jobs right after they are enqueued; this worker picks up
 * anything left behind (a restart mid-job, a failed attempt due for retry) and runs the
 * daily monthly-credit grant that Inngest's cron would otherwise run.
 *
 *   pnpm --filter @atelier/web worker
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const POLL_MS = 2_000;
const GRANT_EVERY_MS = 6 * 3600_000; // the grant is idempotent; running it often is safe

async function main() {
  const { env } = await import("@/lib/env");
  const { drain } = await import("@/lib/jobs");
  const { grantMonthlyCredits } = await import("@/lib/billing");
  const { serviceDb } = await import("@/lib/db");

  if (env().jobsDriver === "inngest") {
    console.log("JOBS_DRIVER is inngest: Inngest runs jobs and the credit cron, so this worker has nothing to do.");
    return;
  }
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  console.log("[worker] running (inline job driver)");
  let lastGrant = 0;
  while (!stopping) {
    try {
      await drain();
      if (Date.now() - lastGrant > GRANT_EVERY_MS) {
        const r = await grantMonthlyCredits();
        console.log(`[worker] monthly credits: ${r.free} free top-ups, ${r.founding} founding grants`);
        lastGrant = Date.now();
      }
    } catch (e) {
      console.error("[worker]", e instanceof Error ? e.message : e);
    }
    await new Promise((res) => setTimeout(res, POLL_MS));
  }
  await drain();
  await serviceDb().end();
  console.log("[worker] stopped");
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
