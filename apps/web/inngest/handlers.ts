import "server-only";
import { registerHandler } from "@/lib/jobs";
import { analyzeAssetNow, embedAssetNow } from "@/lib/processing";
import { rebuildTaste } from "@/lib/taste/rebuild";
import { runGeneration } from "@/lib/generation";
import { runExport } from "@/lib/export-pipeline";
import { runConciergeBuild } from "@/lib/concierge";

/** The five pipeline jobs (+ concierge), shared by the inline driver and Inngest. */
registerHandler("embedAsset", async ({ assetId }) => embedAssetNow(assetId));
registerHandler("analyzeAsset", async ({ assetId }) => {
  await analyzeAssetNow(assetId);
});
registerHandler("rebuildTaste", async ({ workspaceId, force, reason, trackId }) => {
  await rebuildTaste(workspaceId, { force, reason, trackId });
});
registerHandler("runGeneration", async ({ generationId }) => runGeneration(generationId));
registerHandler("runExport", async ({ exportId }) => runExport(exportId));
registerHandler("conciergeBuild", async ({ workspaceId, adminId }) => runConciergeBuild(workspaceId, adminId));
