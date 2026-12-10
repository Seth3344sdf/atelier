import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBody, route, notFound, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { asUser } from "@/lib/db";
import { ASSET_COLUMNS, withUrls, type AssetRow } from "@/lib/assets";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const rows = await asUser(user.id, (tx) => tx<AssetRow[]>`select ${tx.unsafe(ASSET_COLUMNS)} from assets where id = ${id} and status = 'active'`);
  if (!rows[0]) throw notFound();
  const [a] = await withUrls(rows);
  return NextResponse.json(a);
});

const patch = z.object({ caption: z.string().max(400).optional(), tags: z.array(z.string().min(1).max(40)).max(30).optional() });

export const PATCH = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const b = await parseBody(req, patch);
  const rows = await asUser(user.id, (tx) => tx`update assets set caption = coalesce(${b.caption ?? null}, caption),
    tags = coalesce(${b.tags ? b.tags.map((t) => t.toLowerCase()) : null}::text[], tags) where id = ${id} returning id`);
  if (!rows[0]) throw notFound();
  return NextResponse.json({ ok: true });
});
