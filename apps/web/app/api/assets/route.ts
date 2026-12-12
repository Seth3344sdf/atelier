import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBody, route, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { listAssets } from "@/lib/library";
import { asUser } from "@/lib/db";
import { placeOnBoard } from "@/lib/assets";
import { storage } from "@/lib/storage";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { maybeQueueTasteRebuild } from "@/lib/processing";

export const GET = route(async (req) => {
  const user = await apiUser();
  const p = new URL(req.url).searchParams;
  const workspaceId = p.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  await rateLimit("default", user.id);
  const result = await listAssets(user.id, {
    workspaceId,
    q: p.get("q") ?? undefined,
    tag: p.get("tag") ?? undefined,
    origin: p.get("origin") ?? undefined,
    license: p.get("license") ?? undefined,
    color: p.get("color") ?? undefined,
    boardId: p.get("board_id") ?? undefined,
    brandOwned: p.get("brand_owned") === "true",
    product: p.get("product") === "1",
    cursor: p.get("cursor") ?? undefined,
    limit: Number(p.get("limit") ?? 40),
  });
  return NextResponse.json(result);
});

const bulkSchema = z.object({
  workspace_id: z.string().uuid(),
  asset_ids: z.array(z.string().uuid()).min(1).max(500),
  add_tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  remove_tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  add_to_board: z.string().uuid().optional(),
  /** "We own this" attestation: marks brand-owned (licence owned). */
  mark_brand_owned: z.boolean().optional(),
  allow_ai_training: z.boolean().optional(),
  attest_ownership: z.boolean().optional(),
});

export const PATCH = route(async (req) => {
  const user = await apiUser();
  const b = await parseBody(req, bulkSchema);
  await assertWorkspace(user, b.workspace_id, "editor");
  if ((b.mark_brand_owned || b.allow_ai_training) && !b.attest_ownership) throw badRequest("Confirm that your brand owns these images");
  const add = (b.add_tags ?? []).map((t) => t.toLowerCase().trim());
  const remove = (b.remove_tags ?? []).map((t) => t.toLowerCase().trim());
  const updated = await asUser(user.id, async (tx) => {
    let n = 0;
    if (add.length || remove.length) {
      const r = await tx`update assets set tags = (
          select coalesce(array_agg(distinct t), '{}') from unnest(array_cat(tags, ${add}::text[])) t where not (t = any(${remove}::text[])))
        where workspace_id = ${b.workspace_id} and id = any(${b.asset_ids}) returning id`;
      n = r.length;
    }
    if (b.mark_brand_owned !== undefined) {
      const r = b.mark_brand_owned
        ? await tx`update assets set is_brand_owned = true, license = 'owned' where workspace_id = ${b.workspace_id} and id = any(${b.asset_ids})
            and origin not in ('stock_openverse','stock_unsplash','generated','edited') returning id`
        : await tx`update assets set is_brand_owned = false, allow_ai_training = false,
            license = case when origin in ('upload','zip_import','drive','dropbox','arena','extension') then 'third_party_saved' else license end
            where workspace_id = ${b.workspace_id} and id = any(${b.asset_ids}) and license = 'owned' returning id`;
      n = Math.max(n, r.length);
    }
    if (b.allow_ai_training !== undefined) {
      const r = await tx`update assets set allow_ai_training = ${b.allow_ai_training}
        where workspace_id = ${b.workspace_id} and id = any(${b.asset_ids}) and license in ('owned','generated') returning id`;
      n = Math.max(n, r.length);
    }
    return n;
  });
  if (b.add_to_board) await placeOnBoard(b.workspace_id, b.add_to_board, b.asset_ids, user.id);
  if (b.mark_brand_owned !== undefined || b.allow_ai_training !== undefined) {
    await audit({ workspaceId: b.workspace_id, actorId: user.id, action: "assets.ownership", meta: { ids: b.asset_ids, brand_owned: b.mark_brand_owned, training: b.allow_ai_training } });
    await maybeQueueTasteRebuild(b.workspace_id);
  }
  return NextResponse.json({ updated });
});

const deleteSchema = z.object({ workspace_id: z.string().uuid(), asset_ids: z.array(z.string().uuid()).min(1).max(500) });

export const DELETE = route(async (req) => {
  const user = await apiUser();
  const b = await parseBody(req, deleteSchema);
  await assertWorkspace(user, b.workspace_id, "editor");
  const rows = await asUser(user.id, (tx) =>
    tx<{ storage_path: string | null; thumb_path: string | null }[]>`delete from assets where workspace_id = ${b.workspace_id} and id = any(${b.asset_ids}) returning storage_path, thumb_path`,
  );
  await storage().remove("assets", rows.flatMap((r) => [r.storage_path, r.thumb_path]).filter((p): p is string => Boolean(p)));
  await audit({ workspaceId: b.workspace_id, actorId: user.id, action: "assets.delete", meta: { count: rows.length } });
  return NextResponse.json({ deleted: rows.length });
});
