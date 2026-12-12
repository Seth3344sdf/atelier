import "server-only";
import { inngest } from "./client";
import { runJob, type JobPayloads, type JobType } from "@/lib/jobs";
import { grantMonthlyCredits } from "@/lib/billing";
import { syncDueConnections } from "@/lib/performance/integrations/sync";
import "./handlers";

function fn<T extends JobType>(type: T, opts: { concurrency?: number; retries?: number } = {}) {
  return inngest.createFunction(
    {
      id: type,
      retries: (opts.retries ?? 3) as 3,
      concurrency: opts.concurrency ? { limit: opts.concurrency } : undefined,
    },
    { event: `atelier/${type}` },
    async ({ event, step }) => {
      const { jobId, ...payload } = event.data as JobPayloads[T] & { jobId: string };
      await step.run(type, () => runJob(type, payload as unknown as JobPayloads[T], jobId));
      return { ok: true };
    },
  );
}

/** Inngest functions: embedAsset, analyzeAsset, rebuildTaste, runGeneration, runExport (+ concierge). */
export const embedAsset = fn("embedAsset", { concurrency: 10 });
export const analyzeAsset = fn("analyzeAsset", { concurrency: 5 });
export const rebuildTaste = fn("rebuildTaste", { concurrency: 2, retries: 2 });
export const runGeneration = fn("runGeneration", { concurrency: 5, retries: 0 });
export const runExport = fn("runExport", { concurrency: 3, retries: 1 });
export const conciergeBuild = fn("conciergeBuild", { retries: 0 });

/** Daily: Free-plan monthly credits and founding brands' free-period credits (idempotent). */
export const monthlyCredits = inngest.createFunction(
  { id: "monthly-credits", retries: 2 },
  { cron: "TZ=UTC 17 3 * * *" },
  async ({ step }) => step.run("grant", () => grantMonthlyCredits()),
);

/** Daily: pull yesterday's ad results for connected ad accounts whose last sync is over a day old. */
export const adResultsSync = inngest.createFunction(
  { id: "ad-results-sync", retries: 1 },
  { cron: "TZ=UTC 41 4 * * *" },
  async ({ step }) => step.run("sync", () => syncDueConnections()),
);

export const functions = [embedAsset, analyzeAsset, rebuildTaste, runGeneration, runExport, conciergeBuild, monthlyCredits, adResultsSync];
