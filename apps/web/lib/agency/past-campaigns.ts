import "server-only";
/**
 * "Add a past campaign": the brand's own earlier work, uploaded as files or a ZIP with a name,
 * a date and an optional note on how it did. The images become brand past work (licence `owned`),
 * are grouped under the campaign, and a taste rebuild is queued so the profile learns from them.
 * Nothing is fetched from the web: only the uploaded files become images.
 */
import { asUser, serviceDb } from "../db";
import { audit } from "../audit";
import { badRequest, notFound } from "../http";
import { enqueue } from "../jobs";
import { withUrls, type AssetRow } from "../assets";
import { ingestOwnFile, type ImportItemResult } from "../imports/common";
import { readZipImages } from "../imports/zip";

export const MAX_PAST_CAMPAIGN_IMAGES = 60;
export const MAX_PAST_CAMPAIGNS = 100;

export interface PastCampaignInput {
  workspaceId: string;
  name: string;
  ranOn?: string | null;
  resultsNote?: string | null;
  files: { name: string; data: Buffer }[];
  zip?: { name: string; data: Buffer } | null;
}

export interface PastCampaign {
  id: string;
  name: string;
  ran_on: string | null;
  results_note: string | null;
  created_at: Date;
  image_count: number;
  thumb_urls: string[];
}

export async function addPastCampaign(userId: string, input: PastCampaignInput): Promise<{ id: string; imported: number; duplicates: number; failed: { name: string; error: string }[]; rebuild_queued: boolean }> {
  const name = input.name.trim();
  if (!name || name.length > 80) throw badRequest("Give the campaign a name of up to 80 characters");
  if (input.ranOn && !/^\d{4}-\d{2}-\d{2}$/.test(input.ranOn)) throw badRequest("The date must look like 2025-06-30");
  const note = input.resultsNote?.trim().slice(0, 1000) || null;
  const [n] = await serviceDb()<{ n: number }[]>`select count(*)::int as n from past_campaigns where workspace_id = ${input.workspaceId}`;
  if ((n?.n ?? 0) >= MAX_PAST_CAMPAIGNS) throw badRequest(`A workspace can keep up to ${MAX_PAST_CAMPAIGNS} past campaigns`);

  const sources: { name: string; data: Buffer; origin: "upload" | "zip_import" }[] = input.files.map((f) => ({ ...f, origin: "upload" as const }));
  const results: ImportItemResult[] = [];
  if (input.zip) {
    try {
      const parsed = await readZipImages(input.zip.data);
      for (const s of parsed.skipped) results.push({ name: s.name, error: s.reason });
      for (const img of parsed.images) sources.push({ name: img.name, data: img.buffer, origin: "zip_import" });
    } catch (e) {
      throw badRequest(e instanceof Error ? `Could not read the ZIP: ${e.message}` : "Could not read the ZIP");
    }
  }
  if (sources.length === 0) throw badRequest("Add at least one image, or a ZIP with images in it");
  if (sources.length > MAX_PAST_CAMPAIGN_IMAGES) throw badRequest(`Add up to ${MAX_PAST_CAMPAIGN_IMAGES} images per campaign`);

  for (const s of sources) {
    results.push(await ingestOwnFile({
      workspaceId: input.workspaceId, userId, kind: "past_work", allowTraining: false, origin: s.origin, name: s.name, buffer: s.data,
      tags: ["past campaign"],
    }));
  }
  const assetIds = [...new Set(results.map((r) => r.id).filter((x): x is string => Boolean(x)))];
  if (assetIds.length === 0) throw badRequest(`None of those files could be read as images${results[0]?.error ? ` (${results[0].error})` : ""}`);

  const id = await asUser(userId, async (tx) => {
    // An image that was already in the library joins the campaign and is marked as the brand's past work.
    await tx`update assets set is_past_work = true, is_brand_owned = true where id = any(${assetIds}::uuid[]) and workspace_id = ${input.workspaceId} and license = 'owned'`;
    const [row] = await tx<{ id: string }[]>`
      insert into past_campaigns (workspace_id, name, ran_on, results_note, created_by) values (${input.workspaceId}, ${name}, ${input.ranOn ?? null}, ${note}, ${userId}) returning id`;
    for (const a of assetIds) await tx`insert into past_campaign_assets (past_campaign_id, asset_id) values (${row!.id}, ${a}) on conflict do nothing`;
    return row!.id;
  });
  // A forced rebuild: the person just told us this is what the brand looks like.
  let queued = true;
  try {
    await enqueue("rebuildTaste", { workspaceId: input.workspaceId, reason: "past_campaign", force: true }, input.workspaceId);
  } catch (e) {
    queued = false;
    console.warn("[past-campaigns] could not queue the taste rebuild:", e instanceof Error ? e.message : e);
  }
  await audit({ workspaceId: input.workspaceId, actorId: userId, action: "past_campaign.added", targetType: "past_campaign", targetId: id, meta: { name, images: assetIds.length } });
  return {
    id,
    imported: results.filter((r) => r.id && !r.duplicate).length,
    duplicates: results.filter((r) => r.duplicate).length,
    failed: results.filter((r) => r.error).map((r) => ({ name: r.name, error: r.error! })),
    rebuild_queued: queued,
  };
}

export async function listPastCampaigns(userId: string, workspaceId: string): Promise<PastCampaign[]> {
  return asUser(userId, async (tx) => {
    const rows = await tx<{ id: string; name: string; ran_on: string | null; results_note: string | null; created_at: Date; asset_ids: string[] }[]>`
      select p.id, p.name, p.ran_on::text as ran_on, p.results_note, p.created_at,
        coalesce((select array_agg(pa.asset_id) from past_campaign_assets pa join assets a on a.id = pa.asset_id and a.status = 'active' where pa.past_campaign_id = p.id), '{}') as asset_ids
      from past_campaigns p where p.workspace_id = ${workspaceId} order by coalesce(p.ran_on, p.created_at::date) desc, p.created_at desc`;
    const ids = rows.flatMap((r) => r.asset_ids.slice(0, 6));
    const assets = ids.length
      ? await withUrls(await tx<Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url">[]>`select id, storage_path, thumb_path, hotlink_url from assets where id = any(${ids}::uuid[])`)
      : [];
    const thumb = new Map(assets.map((a) => [a.id, a.thumb_url]));
    return rows.map(({ asset_ids, ...r }) => ({ ...r, image_count: asset_ids.length, thumb_urls: asset_ids.slice(0, 6).map((id) => thumb.get(id)).filter((u): u is string => Boolean(u)) }));
  });
}

/** Removes the grouping. The images stay in the library as past work. */
export async function removePastCampaign(userId: string, workspaceId: string, id: string): Promise<void> {
  const rows = await asUser(userId, (tx) => tx`delete from past_campaigns where id = ${id} and workspace_id = ${workspaceId} returning id`);
  if (rows.length === 0) throw notFound("Past campaign not found, or you can't remove it");
  await audit({ workspaceId, actorId: userId, action: "past_campaign.removed", targetType: "past_campaign", targetId: id });
}
