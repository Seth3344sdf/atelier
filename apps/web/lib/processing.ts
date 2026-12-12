import "server-only";
import { TASTE_RULES, type AssetAnalysis } from "@atelier/shared";
import { serviceDb, toVector } from "./db";
import { loadAssetBytes, type AssetRow } from "./assets";
import { colorFamiliesOf, extractPalette } from "./image";
import { embeddingProvider } from "./providers/embedding";
import { llmProvider, normalizeTags } from "./providers/llm";
import { absoluteSignedUrl } from "./storage";
import { enqueue } from "./jobs";
import { shouldRebuild } from "./taste/aggregate";

type Row = Pick<AssetRow, "id" | "workspace_id" | "storage_path" | "hotlink_url" | "mime" | "source_title" | "tags" | "caption" | "is_brand_owned" | "processing" | "status">;

async function loadRow(assetId: string): Promise<Row | null> {
  const [r] = await serviceDb()<Row[]>`
    select id, workspace_id, storage_path, hotlink_url, mime, source_title, tags, caption, is_brand_owned, processing, status
    from assets where id = ${assetId}`;
  return r && r.status === "active" ? r : null;
}

async function setProcessing(assetId: string, key: string, value: string) {
  await serviceDb()`update assets set processing = jsonb_set(processing, ${[key]}, to_jsonb(${value}::text)) where id = ${assetId}`;
}

/** embedAsset: image embedding (768-dim) → assets.embedding. */
export async function embedAssetNow(assetId: string): Promise<void> {
  const a = await loadRow(assetId);
  if (!a) return;
  try {
    const { buffer, mime } = await loadAssetBytes(a);
    const provider = embeddingProvider();
    const url = provider.name === "local" ? undefined : a.storage_path ? await absoluteSignedUrl("assets", a.storage_path, 900) : a.hotlink_url ?? undefined;
    const vec = await provider.embedImage({ buffer, mime, url }, a.workspace_id);
    await serviceDb()`update assets set embedding = ${toVector(vec)}::vector,
      processing = processing || ${serviceDb().json({ embed: "done", embed_model: `${provider.name}:${provider.model}` } as never)} where id = ${assetId}`;
  } catch (err) {
    await setProcessing(assetId, "embed", "failed");
    throw err;
  }
}

/** analyzeAsset: palette (6 swatches) + vision-LLM JSON → palette, tags, caption, analysis. */
export async function analyzeAssetNow(assetId: string, opts: { skipTasteCheck?: boolean } = {}): Promise<AssetAnalysis | null> {
  const a = await loadRow(assetId);
  if (!a) return null;
  const sql = serviceDb();
  try {
    const { buffer, mime } = await loadAssetBytes(a);
    const palette = await extractPalette(buffer, 6);
    await sql`update assets set palette = ${sql.json(palette as never)}, color_families = ${colorFamiliesOf(palette)} where id = ${assetId}`;
    const ctx = (a.processing as { context?: { alt?: string; filename?: string } }).context ?? {};
    const analysis = await llmProvider().analyzeImage(
      { buffer, mime, palette, context: { title: a.source_title, alt: ctx.alt, filename: ctx.filename, isBrandOwned: a.is_brand_owned } },
      a.workspace_id,
    );
    const tags = normalizeTags([...a.tags, ...analysis.tags]);
    await sql`update assets set analysis = ${sql.json(analysis as never)}, tags = ${tags},
      caption = coalesce(caption, ${analysis.caption}),
      processing = processing || ${sql.json({ analyze: "done", analyze_model: llmProvider().name } as never)}
      where id = ${assetId}`;
    if (!opts.skipTasteCheck) await maybeQueueTasteRebuild(a.workspace_id);
    return analysis;
  } catch (err) {
    await setProcessing(assetId, "analyze", "failed");
    throw err;
  }
}

/** Queue a non-forced rebuild when thresholds are met and none is pending. */
export async function maybeQueueTasteRebuild(workspaceId: string, reason = "new_assets"): Promise<boolean> {
  const sql = serviceDb();
  const [state] = await sql<{ analyzed: number; last_count: number | null; last_at: Date | null; pending: number }[]>`
    select
      (select count(*)::int from assets where workspace_id = ${workspaceId} and status = 'active' and analysis is not null and not is_logo
         and origin not in ('generated','edited')) as analyzed,
      (select source_asset_count from taste_profiles where workspace_id = ${workspaceId} and source = 'auto'
         and track_id = (select id from taste_tracks where workspace_id = ${workspaceId} and is_default) order by version desc limit 1) as last_count,
      (select created_at from taste_profiles where workspace_id = ${workspaceId} and source = 'auto'
         and track_id = (select id from taste_tracks where workspace_id = ${workspaceId} and is_default) order by version desc limit 1) as last_at,
      (select count(*)::int from jobs where workspace_id = ${workspaceId} and type = 'rebuildTaste' and status in ('queued','running')) as pending`;
  if (!state || state.pending > 0) return false;
  const [fb] = await sql<{ n: number }[]>`select count(*)::int as n from taste_feedback where workspace_id = ${workspaceId} and created_at > ${state.last_at ?? new Date(0)}`;
  const ok = shouldRebuild({ assetCount: state.analyzed, lastSourceCount: state.last_count, newFeedbackSinceLast: reason === "feedback" ? Math.max(1, fb?.n ?? 0) : 0 });
  if (!ok) return false;
  await enqueue("rebuildTaste", { workspaceId, reason }, workspaceId);
  return true;
}

export const MIN_ASSETS_FOR_TASTE = TASTE_RULES.minAssetsForFirstBuild;
