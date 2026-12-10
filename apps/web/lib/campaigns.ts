import "server-only";
import { campaignGenerationPreset, generateRequestSchema, presetsForChannels, exportRequestSchema, type ChannelId } from "@atelier/shared";
import { asUser, serviceDb } from "./db";
import { badRequest, notFound } from "./http";
import { withUrls, type AssetRow } from "./assets";
import { startGeneration } from "./generation";
import { readGenerations } from "./generations-read";
import { readExports, startExport } from "./export-pipeline";

export const CAMPAIGN_OPTIONS = 12;
export const CAMPAIGN_MAX_REFS = 14;

export interface CampaignRow {
  id: string;
  workspace_id: string;
  name: string;
  source_board_id: string | null;
  brief: string | null;
  channels: ChannelId[];
  status: "draft" | "generating" | "selecting" | "exporting" | "done";
  created_at: Date;
}

export async function createCampaign(userId: string, input: { workspace_id: string; source_board_id: string; name: string; brief: string; channels: ChannelId[] }): Promise<string> {
  return asUser(userId, async (tx) => {
    const [b] = await tx<{ id: string }[]>`select id from boards where id = ${input.source_board_id} and workspace_id = ${input.workspace_id}`;
    if (!b) throw notFound("Board not found");
    const [c] = await tx<{ id: string }[]>`
      insert into campaigns (workspace_id, name, source_board_id, brief, channels, created_by)
      values (${input.workspace_id}, ${input.name}, ${input.source_board_id}, ${input.brief}, ${input.channels}, ${userId}) returning id`;
    return c!.id;
  });
}

export async function listCampaigns(userId: string, workspaceId: string) {
  return asUser(userId, async (tx) => {
    const rows = await tx<(CampaignRow & { board_name: string | null; favorites: number; generated: number; cover_ids: string[] })[]>`
      select c.*, b.name as board_name,
        (select count(*)::int from campaign_items i where i.campaign_id = c.id and i.approved) as favorites,
        (select coalesce(sum(array_length(g.output_asset_ids, 1)), 0)::int from generations g where g.campaign_id = c.id and g.status = 'done') as generated,
        coalesce((select array_agg(x) from (select unnest(g.output_asset_ids) x from generations g where g.campaign_id = c.id and g.status = 'done' limit 4) s), '{}') as cover_ids
      from campaigns c left join boards b on b.id = c.source_board_id
      where c.workspace_id = ${workspaceId} order by c.created_at desc limit 100`;
    const ids = rows.flatMap((r) => r.cover_ids);
    const covers = ids.length
      ? await withUrls(await tx<Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url">[]>`select id, storage_path, thumb_path, hotlink_url from assets where id = any(${ids}::uuid[]) and status = 'active'`)
      : [];
    const byId = new Map(covers.map((c) => [c.id, c.thumb_url]));
    return rows.map(({ cover_ids, ...r }) => ({ ...r, cover_urls: cover_ids.map((id) => byId.get(id)).filter((u): u is string => Boolean(u)) }));
  });
}

export async function getCampaign(userId: string, id: string) {
  const c = await asUser(userId, async (tx) => {
    const [row] = await tx<(CampaignRow & { board_name: string | null })[]>`
      select c.*, b.name as board_name from campaigns c left join boards b on b.id = c.source_board_id where c.id = ${id}`;
    if (!row) return null;
    const favs = await tx<{ asset_id: string }[]>`select asset_id from campaign_items where campaign_id = ${id} and approved and size_preset = 'source'`;
    return { ...row, favorite_ids: favs.map((f) => f.asset_id) };
  });
  if (!c) return null;
  const [generations, exports] = await Promise.all([
    readGenerations(userId, { campaignId: id, limit: 20 }),
    readExports(userId, { workspaceId: c.workspace_id, limit: 50 }).then((all) => all.filter((e) => e.campaign_id === id)),
  ]);
  return { campaign: c, generations, exports, export_presets: presetsForChannels(c.channels), generation_preset: campaignGenerationPreset(c.channels) };
}

/** Moodboard images (excluding never-examples) become the references for the 12 options. */
async function moodboardReferences(workspaceId: string, boardId: string | null): Promise<string[]> {
  if (!boardId) return [];
  const sql = serviceDb();
  const rows = await sql<{ asset_id: string }[]>`
    select bi.asset_id from board_items bi join assets a on a.id = bi.asset_id
    where bi.board_id = ${boardId} and a.workspace_id = ${workspaceId} and a.status = 'active'
      and a.id <> all(coalesce((select never_example_asset_ids from brand_kits where workspace_id = ${workspaceId}), '{}'::uuid[]))
    group by bi.asset_id order by min(bi.z) nulls last, bi.asset_id limit ${CAMPAIGN_MAX_REFS}`;
  return rows.map((r) => r.asset_id);
}

export async function generateCampaignOptions(userId: string, c: CampaignRow, count = CAMPAIGN_OPTIONS) {
  const refs = await moodboardReferences(c.workspace_id, c.source_board_id);
  const req = generateRequestSchema.parse({
    workspace_id: c.workspace_id,
    campaign_id: c.id,
    board_id: null,
    mode: refs.length ? "references" : "generate",
    prompt: c.brief ?? c.name,
    size_preset: campaignGenerationPreset(c.channels),
    num_outputs: count,
    quality: "final",
    reference_asset_ids: refs,
  });
  const r = await startGeneration(userId, req);
  await asUser(userId, (tx) => tx`update campaigns set status = 'generating' where id = ${c.id}`);
  return { generationId: r.generationId, references: refs.length };
}

export async function setFavorites(userId: string, c: CampaignRow, assetIds: string[]) {
  await asUser(userId, async (tx) => {
    if (assetIds.length) {
      const ok = await tx<{ id: string }[]>`
        select a.id from assets a join generations g on g.id = a.generation_id
        where a.id = any(${assetIds}::uuid[]) and g.campaign_id = ${c.id} and a.status = 'active'`;
      if (ok.length !== new Set(assetIds).size) throw badRequest("Favourites must be images generated for this campaign");
    }
    await tx`delete from campaign_items where campaign_id = ${c.id} and size_preset = 'source' and not (asset_id = any(${assetIds}::uuid[]))`;
    for (const id of assetIds) {
      await tx`insert into campaign_items (campaign_id, asset_id, size_preset, approved) values (${c.id}, ${id}, 'source', true)
        on conflict (campaign_id, asset_id, size_preset) do update set approved = true`;
    }
    await tx`update campaigns set status = ${assetIds.length ? "selecting" : "generating"} where id = ${c.id} and status in ('generating','selecting','draft')`;
  });
}

export async function exportCampaign(userId: string, c: CampaignRow, opts: { file_format?: "png" | "jpg" | "webp"; overlay?: unknown }) {
  const favs = await asUser(userId, (tx) => tx<{ asset_id: string }[]>`select asset_id from campaign_items where campaign_id = ${c.id} and approved and size_preset = 'source'`);
  if (!favs.length) throw badRequest("Pick at least one favourite first");
  const req = exportRequestSchema.parse({
    workspace_id: c.workspace_id,
    asset_ids: favs.map((f) => f.asset_id).slice(0, 50),
    presets: presetsForChannels(c.channels),
    format: "zip",
    file_format: opts.file_format ?? "jpg",
    fit: "smart",
    overlay: opts.overlay,
    campaign_id: c.id,
    campaign_name: c.name,
  });
  const { exportId } = await startExport(userId, req);
  await asUser(userId, (tx) => tx`update campaigns set status = 'exporting' where id = ${c.id}`);
  return exportId;
}
