import "server-only";
import type { BrandKitUpdate } from "@atelier/shared";
import { asUser } from "./db";
import { badRequest } from "./http";
import { withUrls, type AssetRow } from "./assets";

export interface BrandKit {
  workspace_id: string;
  brand_name: string | null;
  website_url: string | null;
  industry: string | null;
  logo_asset_id: string | null;
  colors: { hex: string; name: string; role: string }[];
  fonts: { family: string; role: string; source: string }[];
  voice_notes: string | null;
  do_list: string[];
  dont_list: string[];
  never_example_asset_ids: string[];
  updated_at: Date;
}

export async function getBrandKit(userId: string, workspaceId: string) {
  return asUser(userId, async (tx) => {
    const [kit] = await tx<BrandKit[]>`select * from brand_kits where workspace_id = ${workspaceId}`;
    const ids = [kit?.logo_asset_id, ...(kit?.never_example_asset_ids ?? [])].filter((x): x is string => Boolean(x));
    const assets = ids.length
      ? await withUrls(await tx<Pick<AssetRow, "id" | "storage_path" | "thumb_path" | "hotlink_url">[]>`
          select id, storage_path, thumb_path, hotlink_url from assets where id = any(${ids}::uuid[]) and status = 'active'`)
      : [];
    const byId = new Map(assets.map((a) => [a.id, a.thumb_url]));
    return {
      kit: kit ?? null,
      logo_url: kit?.logo_asset_id ? byId.get(kit.logo_asset_id) ?? null : null,
      never_examples: (kit?.never_example_asset_ids ?? []).map((id) => ({ id, thumb_url: byId.get(id) ?? null })).filter((x) => x.thumb_url),
    };
  });
}

export async function updateBrandKit(userId: string, workspaceId: string, patch: BrandKitUpdate) {
  await asUser(userId, async (tx) => {
    const refs = [patch.logo_asset_id, ...(patch.never_example_asset_ids ?? [])].filter((x): x is string => Boolean(x));
    if (refs.length) {
      const ok = await tx<{ id: string }[]>`select id from assets where id = any(${refs}::uuid[]) and workspace_id = ${workspaceId} and status = 'active'`;
      if (ok.length !== new Set(refs).size) throw badRequest("Referenced images must belong to this workspace");
    }
    const sets: [string, unknown][] = [];
    const scalar = ["brand_name", "website_url", "industry", "logo_asset_id", "voice_notes"] as const;
    for (const k of scalar) if (patch[k] !== undefined) sets.push([k, patch[k] === "" ? null : patch[k]]);
    for (const k of ["do_list", "dont_list", "never_example_asset_ids"] as const) if (patch[k] !== undefined) sets.push([k, patch[k]]);
    for (const k of ["colors", "fonts"] as const) if (patch[k] !== undefined) sets.push([k, tx.json(patch[k] as never)]);
    for (const [k, v] of sets) await tx`update brand_kits set ${tx(k)} = ${v as never} where workspace_id = ${workspaceId}`;
    if (patch.logo_asset_id) await tx`update assets set is_logo = true, is_brand_owned = true where id = ${patch.logo_asset_id}`;
  });
}
