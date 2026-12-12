import "server-only";
/**
 * Extra brand kit material: alternative logos, transparent product files, packaging, approved and
 * rejected examples, and guideline documents.
 *
 * Everything here is the brand's own upload (licence `owned`). A rejected example is also added to
 * the brand kit's never-examples, so it steers generation away and never feeds the taste profile as
 * something to imitate. Guideline text is stored as untrusted data.
 */
import sharp from "sharp";
import { asUser, serviceDb } from "../db";
import { audit } from "../audit";
import { badRequest, notFound } from "../http";
import { ingestImage, IngestError, withUrls, type AssetRow } from "../assets";
import { extractGuidelineText, MAX_GUIDELINE_CHARS, UnreadableDocument } from "./pdf-text";

export const KIT_ITEM_KINDS = ["alt_logo", "transparent_product", "packaging", "approved_example", "rejected_example", "guideline"] as const;
export type KitItemKind = (typeof KIT_ITEM_KINDS)[number];
export const KIT_ITEM_LABEL: Record<KitItemKind, string> = {
  alt_logo: "Alternative logos",
  transparent_product: "Transparent product files",
  packaging: "Packaging",
  approved_example: "Approved examples",
  rejected_example: "Rejected examples",
  guideline: "Guideline documents",
};
export const MAX_KIT_ITEMS = 120;
const MAX_NEVER_EXAMPLES = 20;

export interface KitItem {
  id: string;
  kind: KitItemKind;
  asset_id: string | null;
  file_name: string | null;
  note: string | null;
  thumb_url: string | null;
  /** For guidelines: how much text was read, and the start of it. */
  text_chars: number | null;
  text_preview: string | null;
  created_at: Date;
}

export async function listKitItems(userId: string, workspaceId: string): Promise<KitItem[]> {
  return asUser(userId, async (tx) => {
    const rows = await tx<{ id: string; kind: KitItemKind; asset_id: string | null; file_name: string | null; note: string | null; text_chars: number | null; text_preview: string | null; created_at: Date }[]>`
      select id, kind, asset_id, file_name, note, char_length(extracted_text) as text_chars, left(extracted_text, 280) as text_preview, created_at
      from brand_kit_items where workspace_id = ${workspaceId} order by created_at desc limit ${MAX_KIT_ITEMS}`;
    const ids = rows.map((r) => r.asset_id).filter((x): x is string => Boolean(x));
    const assets = ids.length
      ? await withUrls(await tx<Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url">[]>`
          select id, storage_path, thumb_path, hotlink_url from assets where id = any(${ids}::uuid[]) and status = 'active'`)
      : [];
    const thumb = new Map(assets.map((a) => [a.id, a.thumb_url]));
    return rows.map((r) => ({ ...r, thumb_url: r.asset_id ? thumb.get(r.asset_id) ?? null : null }));
  });
}

async function assertRoom(workspaceId: string): Promise<void> {
  const [n] = await serviceDb()<{ n: number }[]>`select count(*)::int as n from brand_kit_items where workspace_id = ${workspaceId}`;
  if ((n?.n ?? 0) >= MAX_KIT_ITEMS) throw badRequest(`The brand kit can hold up to ${MAX_KIT_ITEMS} extra files`);
}

export async function addKitImage(userId: string, workspaceId: string, kind: Exclude<KitItemKind, "guideline">, file: { name: string; data: Buffer }): Promise<{ id: string; asset_id: string; warning?: string }> {
  await assertRoom(workspaceId);
  let warning: string | undefined;
  if (kind === "transparent_product") {
    const meta = await sharp(file.data).metadata().catch(() => null);
    if (!meta?.hasAlpha) warning = "This file has no transparency. It was added, but a PNG or WebP with a transparent background works better.";
  }
  let assetId: string;
  try {
    const r = await ingestImage({
      workspaceId, userId, buffer: file.data, origin: "upload", license: "owned", sourceTitle: file.name,
      isBrandOwned: true,
      isLogo: kind === "alt_logo",
      isProductPhoto: kind === "transparent_product" || kind === "packaging",
      isPastWork: kind === "approved_example",
      context: { filename: file.name },
    });
    assetId = r.id;
  } catch (e) {
    if (e instanceof IngestError) throw badRequest(e.message);
    throw e;
  }
  const id = await asUser(userId, async (tx) => {
    const [row] = await tx<{ id: string }[]>`
      insert into brand_kit_items (workspace_id, kind, asset_id, file_name, created_by) values (${workspaceId}, ${kind}, ${assetId}, ${file.name.slice(0, 200)}, ${userId}) returning id`;
    if (kind === "rejected_example") {
      const [kit] = await tx<{ never_example_asset_ids: string[] }[]>`select never_example_asset_ids from brand_kits where workspace_id = ${workspaceId}`;
      const cur = kit?.never_example_asset_ids ?? [];
      if (!cur.includes(assetId) && cur.length < MAX_NEVER_EXAMPLES) {
        await tx`update brand_kits set never_example_asset_ids = array_append(never_example_asset_ids, ${assetId}::uuid) where workspace_id = ${workspaceId}`;
      }
    }
    return row!.id;
  });
  await audit({ workspaceId, actorId: userId, action: "brand_kit.item_added", targetType: "brand_kit_item", targetId: id, meta: { kind } });
  return { id, asset_id: assetId, warning };
}

export async function addGuideline(userId: string, workspaceId: string, input: { file?: { name: string; mime: string; data: Buffer }; pastedText?: string; name?: string }): Promise<{ id: string; chars: number }> {
  await assertRoom(workspaceId);
  let text: string;
  if (input.file) {
    try {
      text = extractGuidelineText(input.file);
    } catch (e) {
      if (e instanceof UnreadableDocument) throw badRequest(e.message);
      throw e;
    }
  } else {
    text = (input.pastedText ?? "").trim().slice(0, MAX_GUIDELINE_CHARS);
    if (text.length < 20) throw badRequest("Paste at least a few sentences of the guideline");
  }
  const name = (input.file?.name ?? input.name ?? "Pasted guideline").slice(0, 200);
  const [row] = await asUser(userId, (tx) => tx<{ id: string }[]>`
    insert into brand_kit_items (workspace_id, kind, file_name, extracted_text, created_by) values (${workspaceId}, 'guideline', ${name}, ${text}, ${userId}) returning id`);
  await audit({ workspaceId, actorId: userId, action: "brand_kit.item_added", targetType: "brand_kit_item", targetId: row!.id, meta: { kind: "guideline", chars: text.length } });
  return { id: row!.id, chars: text.length };
}

/** Removes the kit entry. The image itself stays in the library; a rejected example also leaves the never-examples. */
export async function removeKitItem(userId: string, workspaceId: string, itemId: string): Promise<void> {
  await asUser(userId, async (tx) => {
    const [row] = await tx<{ kind: KitItemKind; asset_id: string | null }[]>`delete from brand_kit_items where id = ${itemId} and workspace_id = ${workspaceId} returning kind, asset_id`;
    if (!row) throw notFound("That file is not in the brand kit, or you can't remove it");
    if (row.kind === "rejected_example" && row.asset_id) {
      await tx`update brand_kits set never_example_asset_ids = array_remove(never_example_asset_ids, ${row.asset_id}::uuid) where workspace_id = ${workspaceId}`;
    }
  });
  await audit({ workspaceId, actorId: userId, action: "brand_kit.item_removed", targetType: "brand_kit_item", targetId: itemId });
}
