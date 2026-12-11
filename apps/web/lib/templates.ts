import "server-only";
import { asUser, serviceDb } from "./db";
import { ingestImage, loadAssetBytes, withUrls, IngestError, type AssetRow } from "./assets";
import { assertBoardQuota, PlanLimitError } from "./plan-limits";
import { audit } from "./audit";
import { env } from "./env";
import { notFound } from "./http";

/**
 * Template gallery. A template is a board marked is_template in a workspace
 * that opted in to the showcase. Row Level Security already limits what any
 * signed-in user can read to those boards and, on them, only CC0, generated
 * and brand-owned images — never saved web images.
 *
 * Using a template copies it into the user's workspace:
 *  - CC0 images keep their licence, source and attribution (origin 'template').
 *  - A showcasing brand's own/generated images arrive as private references
 *    (license 'third_party_saved', allow_ai_training false), attributed to
 *    the template. They are never used for training, same as any saved image.
 *  - The tldraw snapshot is copied with asset ids remapped; shapes whose image
 *    couldn't be copied, and generation slots, are dropped.
 */

export const TEMPLATE_CATEGORIES = ["moodboard", "launch", "seasonal", "social", "product", "lookbook"] as const;

export interface TemplateSummary {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  showcase: string;
  image_count: number;
  uses: number;
  covers: string[];
  own: boolean;
}

type TemplateAsset = Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url"> & {
  license: string; caption: string | null; width: number | null; height: number | null;
};

async function showcaseNames(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await serviceDb()<{ id: string; name: string }[]>`
    select id, name from workspaces where id = any(${ids}::uuid[]) and opt_in_showcase`;
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function listTemplates(userId: string, opts: { category?: string | null } = {}): Promise<TemplateSummary[]> {
  return asUser(userId, async (tx) => {
    const boards = await tx<{ id: string; workspace_id: string; name: string; description: string | null; template_category: string | null; template_uses: number; member: boolean }[]>`
      select b.id, b.workspace_id, b.name, b.description, b.template_category, b.template_uses,
        public.is_workspace_member(b.workspace_id) as member
      from boards b
      where b.is_template and public.is_showcase_workspace(b.workspace_id)
        and (${opts.category ?? null}::text is null or b.template_category = ${opts.category ?? null})
      order by b.template_uses desc, b.updated_at desc limit 60`;
    if (boards.length === 0) return [];
    // Only showcase-safe licences, even for the template owner's own preview.
    const items = await tx<(TemplateAsset & { board_id: string; z: number })[]>`
      select distinct on (bi.board_id, a.id) bi.board_id, a.id, a.storage_path, a.thumb_path, a.hotlink_url, a.license, a.caption, a.width, a.height, bi.z
      from board_items bi join assets a on a.id = bi.asset_id
      where bi.board_id = any(${boards.map((b) => b.id)}::uuid[]) and a.status = 'active' and a.license in ('cc0','owned','generated')
      order by bi.board_id, a.id, bi.z`;
    const urls = await withUrls(items);
    const names = await showcaseNames([...new Set(boards.map((b) => b.workspace_id))]);
    return boards.map((b) => {
      // The cover follows the board's own order (first placed first), like a member's board list.
      const mine = urls.filter((u) => u.board_id === b.id).sort((x, y) => x.z - y.z);
      return {
        id: b.id, name: b.name, description: b.description, category: b.template_category, uses: b.template_uses,
        showcase: names.get(b.workspace_id) ?? "Showcase", image_count: mine.length,
        covers: mine.slice(0, 4).map((u) => u.thumb_url), own: b.member,
      };
    });
  });
}

export interface TemplateDetail extends TemplateSummary {
  images: { id: string; thumb_url: string; license: string; caption: string | null; width: number | null; height: number | null }[];
  notes: string[];
  swatches: string[];
}

export async function getTemplate(userId: string, templateId: string): Promise<TemplateDetail> {
  const [summary] = (await listTemplates(userId)).filter((t) => t.id === templateId);
  if (!summary) throw notFound("Template not found");
  return asUser(userId, async (tx) => {
    const assets = await tx<TemplateAsset[]>`
      select distinct a.id, a.storage_path, a.thumb_path, a.hotlink_url, a.license, a.caption, a.width, a.height
      from board_items bi join assets a on a.id = bi.asset_id
      where bi.board_id = ${templateId} and a.status = 'active' and a.license in ('cc0','owned','generated')`;
    const extras = await tx<{ kind: string; note: string | null }[]>`
      select kind, note from board_items where board_id = ${templateId} and kind in ('note','swatch') and note is not null order by z`;
    return {
      ...summary,
      images: (await withUrls(assets)).map((a) => ({ id: a.id, thumb_url: a.thumb_url, license: a.license, caption: a.caption, width: a.width, height: a.height })),
      notes: extras.filter((e) => e.kind === "note").map((e) => e.note!).slice(0, 20),
      swatches: extras.filter((e) => e.kind === "swatch" && /^#[0-9a-f]{6}$/i.test(e.note!)).map((e) => e.note!).slice(0, 12),
    };
  });
}

interface SnapshotRecord { typeName?: string; type?: string; id?: string; props?: Record<string, unknown> }

/** Remap asset ids inside a tldraw document snapshot; drop image shapes we couldn't copy. */
export function remapSnapshot(snapshot: unknown, map: Map<string, string>): unknown {
  if (!snapshot || typeof snapshot !== "object") return null;
  const snap = snapshot as { store?: Record<string, SnapshotRecord>; schema?: unknown };
  if (!snap.store) return null;
  const store: Record<string, SnapshotRecord> = {};
  for (const [key, rec] of Object.entries(snap.store)) {
    if (rec.typeName === "shape" && rec.type === "atelier-image") {
      const next = map.get(String(rec.props?.assetId ?? ""));
      if (!next) continue;
      store[key] = { ...rec, props: { ...rec.props, assetId: next } };
    } else if (rec.typeName === "shape" && rec.type === "atelier-slot") {
      continue; // generation slots belong to the template's own generations
    } else {
      store[key] = rec;
    }
  }
  return { ...snap, store };
}

/**
 * Copy a template into a workspace as a new moodboard. Returns the new board
 * id and how many images were copied / skipped.
 */
export async function instantiateTemplate(opts: { userId: string; workspaceId: string; templateId: string; name?: string }): Promise<{ boardId: string; copied: number; skipped: number }> {
  const { userId, workspaceId, templateId } = opts;
  await assertBoardQuota(workspaceId);
  const tpl = await asUser(userId, async (tx) => {
    const [b] = await tx<{ id: string; workspace_id: string; name: string; description: string | null; tldraw_snapshot: unknown }[]>`
      select id, workspace_id, name, description, tldraw_snapshot from boards
      where id = ${templateId} and is_template and public.is_showcase_workspace(workspace_id)`;
    if (!b) return null;
    const items = await tx<{ shape_id: string | null; kind: string; asset_id: string | null; x: number; y: number; w: number; h: number; rotation: number; z: number; group_id: string | null; note: string | null }[]>`
      select shape_id, kind, asset_id, x, y, w, h, rotation, z, group_id, note from board_items where board_id = ${templateId}`;
    const assets = await tx<(Pick<AssetRow, "id" | "storage_path" | "hotlink_url" | "mime"> & {
      license: string; caption: string | null; source_url: string | null; source_page_url: string | null; source_title: string | null; attribution_text: string | null; tags: string[];
    })[]>`
      select id, storage_path, hotlink_url, mime, license, caption, source_url, source_page_url, source_title, attribution_text, tags
      from assets where id in (select asset_id from board_items where board_id = ${templateId})
        and status = 'active' and license in ('cc0','owned','generated')`;
    return { board: b, items, assets };
  });
  if (!tpl) throw notFound("Template not found");
  const sameWorkspace = tpl.board.workspace_id === workspaceId;
  const showcase = (await showcaseNames([tpl.board.workspace_id])).get(tpl.board.workspace_id) ?? "a showcase workspace";
  const templateUrl = `${env().APP_URL}/templates/${templateId}`;

  const map = new Map<string, string>();
  let skipped = 0;
  for (const a of tpl.assets) {
    if (sameWorkspace) {
      map.set(a.id, a.id);
      continue;
    }
    try {
      const { buffer } = await loadAssetBytes(a);
      const cc0 = a.license === "cc0";
      const r = await ingestImage({
        workspaceId, userId, buffer, origin: "template",
        license: cc0 ? "cc0" : "third_party_saved",
        sourceUrl: cc0 ? a.source_url : null,
        sourcePageUrl: cc0 ? a.source_page_url ?? templateUrl : templateUrl,
        sourceTitle: a.source_title ?? a.caption,
        attributionText: cc0 ? a.attribution_text : `From the “${tpl.board.name}” template by ${showcase}. Reference only.`,
        caption: a.caption, tags: a.tags.slice(0, 20), allowAiTraining: false,
      });
      map.set(a.id, r.id);
    } catch (e) {
      if (e instanceof IngestError && e.code === "plan_limit") throw new PlanLimitError(e.message);
      skipped++;
    }
  }

  const snapshot = remapSnapshot(tpl.board.tldraw_snapshot, map);
  const boardId = await asUser(userId, async (tx) => {
    const [b] = await tx<{ id: string }[]>`
      insert into boards (workspace_id, name, description, is_moodboard, created_by, tldraw_snapshot)
      values (${workspaceId}, ${(opts.name ?? tpl.board.name).slice(0, 80)}, ${tpl.board.description}, true, ${userId},
        ${snapshot ? tx.json(snapshot as never) : null})
      returning id`;
    for (const it of tpl.items) {
      if (it.kind === "generation_slot" || (it.asset_id && !map.has(it.asset_id))) continue;
      // Without a snapshot, images are placed by the board client on first open.
      const shapeId = snapshot ? it.shape_id : null;
      if (!snapshot && !it.asset_id) continue;
      await tx`insert into board_items (board_id, shape_id, kind, asset_id, x, y, w, h, rotation, z, group_id, note)
        values (${b!.id}, ${shapeId}, ${it.kind}, ${it.asset_id ? map.get(it.asset_id)! : null},
          ${it.x}, ${it.y}, ${it.w}, ${it.h}, ${it.rotation}, ${it.z}, ${it.group_id}, ${it.note})`;
    }
    return b!.id;
  });
  await serviceDb()`update boards set template_uses = template_uses + 1 where id = ${templateId}`;
  await audit({ workspaceId, actorId: userId, action: "template.used", targetType: "board", targetId: boardId, meta: { templateId, copied: map.size, skipped } });
  return { boardId, copied: sameWorkspace ? 0 : map.size, skipped };
}
