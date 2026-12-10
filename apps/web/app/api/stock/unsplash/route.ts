import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { addUnsplashAsset, unsplashAttribution, unsplashConfigured, unsplashPhoto, unsplashSearch } from "@/lib/stock";

export const runtime = "nodejs";

/** GET ?q=&page= — Unsplash search. Results are hotlinked (images.unsplash.com), never proxied. */
export const GET = route(async (req) => {
  const user = await apiUser();
  if (!unsplashConfigured()) return NextResponse.json({ configured: false, results: [] });
  await rateLimit("stock", user.id);
  const sp = new URL(req.url).searchParams;
  const q = (sp.get("q") ?? "").trim();
  if (!q) throw badRequest("q required");
  const page = Math.min(50, Math.max(1, Number(sp.get("page") ?? 1) || 1));
  const data = await unsplashSearch(q.slice(0, 200), page);
  return NextResponse.json({
    configured: true,
    total: data.total,
    pages: data.total_pages,
    results: data.results.map((p) => ({ id: p.id, thumbnail: p.urls.small, width: p.width, height: p.height, alt: p.alt_description, attribution: unsplashAttribution(p) })),
  });
});

const addSchema = z.object({ workspace_id: uuid, board_id: uuid.nullish(), ids: z.array(z.string()).min(1).max(30) });

/** Add Unsplash photos to the library as hotlinked assets and fire the download trigger for each. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, addSchema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("stock", user.id);
  const results = [];
  for (const id of body.ids) {
    const photo = await unsplashPhoto(id);
    const r = await addUnsplashAsset({ workspaceId: body.workspace_id, userId: user.id, photo, boardId: body.board_id });
    results.push({ id, asset_id: r.id, duplicate: r.duplicate });
  }
  return NextResponse.json({ results });
});
