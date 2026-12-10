import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { openverseAttribution, openverseDetail, openverseSearch } from "@/lib/stock";
import { fetchImage, RemoteFetchError } from "@/lib/fetch-remote";
import { ingestImage, IngestError } from "@/lib/assets";

export const runtime = "nodejs";

/** GET ?q=&page=&include_by=0|1 — search Openverse (CC0 + PDM by default). */
export const GET = route(async (req) => {
  const user = await apiUser();
  await rateLimit("stock", user.id);
  const sp = new URL(req.url).searchParams;
  const q = (sp.get("q") ?? "").trim();
  if (!q) throw badRequest("q required");
  const page = Math.min(50, Math.max(1, Number(sp.get("page") ?? 1) || 1));
  const data = await openverseSearch(q.slice(0, 200), page, sp.get("include_by") === "1");
  return NextResponse.json({
    total: data.result_count,
    pages: data.page_count,
    results: data.results.map((r) => ({
      id: r.id,
      title: r.title,
      thumbnail: r.thumbnail ?? r.url,
      width: r.width,
      height: r.height,
      license: r.license,
      creator: r.creator,
      landing: r.foreign_landing_url,
      attribution: openverseAttribution(r),
    })),
  });
});

const importSchema = z.object({ workspace_id: uuid, board_id: uuid.nullish(), ids: z.array(z.string()).min(1).max(30), include_by: z.boolean().default(false) });

/** Save chosen Openverse images. Licence is re-verified server-side and stored with attribution. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, importSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("stock", user.id);
  const results: { id: string; asset_id?: string; duplicate?: boolean; error?: string }[] = [];
  for (const id of body.ids) {
    try {
      const img = await openverseDetail(id, body.include_by);
      const { buffer } = await fetchImage(img.url);
      const r = await ingestImage({
        workspaceId: body.workspace_id,
        userId: user.id,
        buffer,
        origin: "stock_openverse",
        license: img.atelierLicense,
        sourceUrl: img.url,
        sourcePageUrl: img.foreign_landing_url ?? null,
        sourceTitle: img.title ?? null,
        attributionText: openverseAttribution(img),
        tags: (img.tags ?? []).map((t) => t.name.toLowerCase()).slice(0, 10),
        boardId: body.board_id ?? null,
        context: { alt: img.title ?? undefined },
      });
      results.push({ id, asset_id: r.id, duplicate: r.duplicate });
    } catch (e) {
      if (e instanceof RemoteFetchError || e instanceof IngestError) results.push({ id, error: e.message });
      else if (e instanceof Error && "status" in e) results.push({ id, error: e.message });
      else throw e;
    }
  }
  return NextResponse.json({ results });
});
