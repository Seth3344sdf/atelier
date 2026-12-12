import "server-only";
import { campaignGenerationPreset, generateRequestSchema, exportRequestSchema, type ChannelId } from "@atelier/shared";
import { asUser, serviceDb } from "./db";
import { badRequest, notFound } from "./http";
import { withUrls, type AssetRow } from "./assets";
import { startGeneration } from "./generation";
import { readGenerations } from "./generations-read";
import { readExports, startExport } from "./export-pipeline";
import { audit } from "./audit";
import { assertCanExport } from "./agency/policies";
import { campaignApproval } from "./agency/approvals";
import { campaignPresets } from "./agency/documents";
import type { ApprovalState } from "./agency/workflow";

export const CAMPAIGN_OPTIONS = 12;
export const CAMPAIGN_MAX_REFS = 14;
/** A social set: nine squares that read as one grid, plus three stories. Twelve images, the same cost as twelve options. */
export const SOCIAL_SET = { grid: 9, stories: 3 } as const;
export const SEASONAL_MAX_IMAGES = 6;
export const CAMPAIGN_KINDS = ["standard", "social_set", "seasonal"] as const;
export type CampaignKind = (typeof CAMPAIGN_KINDS)[number];

export interface CampaignRow {
  id: string;
  workspace_id: string;
  name: string;
  source_board_id: string | null;
  brief: string | null;
  channels: ChannelId[];
  status: "draft" | "generating" | "selecting" | "exporting" | "done";
  approval_state: ApprovalState;
  kind: CampaignKind;
  parent_campaign_id: string | null;
  /** { custom_sizes?: ["custom:1200x400"], season?: string, note?: string } */
  meta: Record<string, unknown>;
  created_at: Date;
}

export async function createCampaign(userId: string, input: { workspace_id: string; source_board_id: string; name: string; brief: string; channels: ChannelId[]; kind?: "standard" | "social_set"; custom_sizes?: string[] }): Promise<string> {
  return asUser(userId, async (tx) => {
    const [b] = await tx<{ id: string }[]>`select id from boards where id = ${input.source_board_id} and workspace_id = ${input.workspace_id} and deleted_at is null`;
    if (!b) throw notFound("Board not found");
    const [c] = await tx<{ id: string }[]>`
      insert into campaigns (workspace_id, name, source_board_id, brief, channels, created_by, kind, meta)
      values (${input.workspace_id}, ${input.name}, ${input.source_board_id}, ${input.brief}, ${input.channels}, ${userId}, ${input.kind ?? "standard"},
        ${tx.json({ custom_sizes: input.custom_sizes ?? [] } as never)}) returning id`;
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
    const versions = await tx<{ id: string; name: string; meta: Record<string, unknown> }[]>`select id, name, meta from campaigns where parent_campaign_id = ${id} order by created_at desc limit 12`;
    const [parent] = row.parent_campaign_id ? await tx<{ id: string; name: string }[]>`select id, name from campaigns where id = ${row.parent_campaign_id}` : [];
    return { ...row, favorite_ids: favs.map((f) => f.asset_id), seasonal_versions: versions.map((v) => ({ id: v.id, name: v.name, season: typeof v.meta?.season === "string" ? v.meta.season : null })), parent: parent ?? null };
  });
  if (!c) return null;
  const [generations, exports, approval] = await Promise.all([
    readGenerations(userId, { campaignId: id, limit: 20 }),
    readExports(userId, { workspaceId: c.workspace_id, limit: 50 }).then((all) => all.filter((e) => e.campaign_id === id)),
    campaignApproval(id, userId),
  ]);
  return { campaign: c, generations, exports, approval, export_presets: campaignPresets(c.channels, c.meta), generation_preset: c.kind === "social_set" ? "ig_square" : campaignGenerationPreset(c.channels) };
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

/** What a social set asks of each image, so nine of them read as one grid. */
export const SOCIAL_SET_DIRECTION =
  "This is one image of a set of nine shown together as a 3×3 social grid: keep one palette, one quality of light and one level of detail across the set, " +
  "vary the subject and framing from image to image (close, medium, wide, detail), and leave quiet space so neighbouring images do not fight.";

async function generateSocialSet(userId: string, c: CampaignRow, refs: string[]) {
  const base = { workspace_id: c.workspace_id, campaign_id: c.id, board_id: null, mode: refs.length ? "references" : "generate", quality: "final", reference_asset_ids: refs };
  const grid = await startGeneration(userId, generateRequestSchema.parse({ ...base, prompt: `${c.brief ?? c.name}\n\n${SOCIAL_SET_DIRECTION}`.slice(0, 2000), size_preset: "ig_square", num_outputs: SOCIAL_SET.grid }));
  const stories = await startGeneration(userId, generateRequestSchema.parse({ ...base, prompt: `${c.brief ?? c.name}\n\nA vertical story from the same set as the grid: same palette and light, with clear space at the top and bottom for the interface.`.slice(0, 2000), size_preset: "story", num_outputs: SOCIAL_SET.stories }));
  await asUser(userId, (tx) => tx`update campaigns set status = 'generating' where id = ${c.id}`);
  return { generationId: grid.generationId, storyGenerationId: stories.generationId, references: refs.length };
}

export async function generateCampaignOptions(userId: string, c: CampaignRow, count = CAMPAIGN_OPTIONS): Promise<{ generationId: string; storyGenerationId?: string; references: number }> {
  const refs = await moodboardReferences(c.workspace_id, c.source_board_id);
  if (c.kind === "social_set") return generateSocialSet(userId, c, refs);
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
  // Workspace policy: who may export, and whether export waits for approval.
  await assertCanExport(c.workspace_id, userId, c);
  const req = exportRequestSchema.parse({
    workspace_id: c.workspace_id,
    asset_ids: favs.map((f) => f.asset_id).slice(0, 50),
    presets: campaignPresets(c.channels, c.meta),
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

export const SEASONS = ["Spring", "Summer", "Autumn", "Winter", "Holiday", "New Year", "Valentine's Day", "Back to school", "Black Friday"] as const;

export function seasonalPrompt(season: string, note?: string | null): string {
  return [
    `Restyle this image for ${season}: change the colour mood, the light, the props and the setting details so it clearly belongs to ${season}.`,
    "Keep the composition, the framing, the camera angle and the product exactly as they are. Do not move, redraw or relabel the product.",
    note ? `Direction: ${note}` : "",
  ].filter(Boolean).join(" ");
}

/**
 * "Seasonal version": a new campaign linked to this one, in which each chosen image is restyled
 * for a season or occasion while its composition and product stay put. One credit per image.
 */
export async function createSeasonalVersion(userId: string, c: CampaignRow, input: { season: string; note?: string | null; asset_ids: string[] }): Promise<{ id: string; generation_ids: string[]; credits: number }> {
  const season = input.season.trim();
  if (season.length < 2 || season.length > 40) throw badRequest("Name the season or occasion");
  const ids = [...new Set(input.asset_ids)];
  if (ids.length === 0) throw badRequest("Choose at least one image to restyle");
  if (ids.length > SEASONAL_MAX_IMAGES) throw badRequest(`Restyle up to ${SEASONAL_MAX_IMAGES} images at a time`);
  const id = await asUser(userId, async (tx) => {
    const ok = await tx<{ id: string }[]>`
      select a.id from assets a join generations g on g.id = a.generation_id
      where a.id = any(${ids}::uuid[]) and g.campaign_id = ${c.id} and a.status = 'active'`;
    if (ok.length !== ids.length) throw badRequest("Choose images that were made for this campaign");
    const [row] = await tx<{ id: string }[]>`
      insert into campaigns (workspace_id, name, source_board_id, brief, channels, created_by, kind, parent_campaign_id, meta)
      values (${c.workspace_id}, ${`${c.name} · ${season}`.slice(0, 80)}, ${c.source_board_id}, ${c.brief}, ${c.channels}, ${userId}, 'seasonal', ${c.id},
        ${tx.json({ season, note: input.note?.trim() || null, custom_sizes: (c.meta?.custom_sizes as string[] | undefined) ?? [] } as never)})
      returning id`;
    return row!.id;
  });
  const generationIds: string[] = [];
  let credits = 0;
  try {
    for (const assetId of ids) {
      const r = await startGeneration(userId, generateRequestSchema.parse({
        workspace_id: c.workspace_id, campaign_id: id, board_id: null, mode: "edit", prompt: seasonalPrompt(season, input.note),
        source_asset_id: assetId, num_outputs: 1, quality: "final", reference_asset_ids: [],
      }));
      generationIds.push(r.generationId);
      credits += r.credits;
    }
  } finally {
    await asUser(userId, (tx) => tx`update campaigns set status = ${generationIds.length ? "generating" : "draft"} where id = ${id}`);
  }
  await audit({ workspaceId: c.workspace_id, actorId: userId, action: "campaign.seasonal", targetType: "campaign", targetId: id, meta: { from: c.id, season, images: ids.length, credits } });
  return { id, generation_ids: generationIds, credits };
}
