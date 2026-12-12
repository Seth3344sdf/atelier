import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { extensionUser } from "@/lib/api-auth";
import { asUser } from "@/lib/db";
import { listWorkspaces } from "@/lib/workspace";
import { withUrls } from "@/lib/assets";
import { preflight, withExtensionCors } from "@/lib/extension";
import { env } from "@/lib/env";

export const runtime = "nodejs";

export const OPTIONS = (req: Request) => preflight(req);

/** Popup data: who am I, workspaces + boards (pickers), last 5 saves. */
export const GET = route(async (req) => {
  const user = await extensionUser(req, "read");
  const workspaces = await listWorkspaces(user.id);
  const ids = workspaces.map((w) => w.id);
  const [boards, recent] = await asUser(user.id, async (tx) => [
    await tx<{ id: string; name: string; workspace_id: string }[]>`
      select id, name, workspace_id from boards where workspace_id = any(${ids}::uuid[]) and not is_template and deleted_at is null and archived_at is null order by updated_at desc limit 200`,
    await tx<{ id: string; workspace_id: string; storage_path: string | null; thumb_path: string | null; hotlink_url: string | null; source_page_url: string | null; source_title: string | null; created_at: Date }[]>`
      select id, workspace_id, storage_path, thumb_path, hotlink_url, source_page_url, source_title, created_at from assets
      where workspace_id = any(${ids}::uuid[]) and origin = 'extension' and created_by = ${user.id} and status = 'active'
      order by created_at desc limit 5`,
  ]);
  const recentWithUrls = await withUrls(recent);
  return withExtensionCors(
    NextResponse.json({
      user: { email: user.email },
      app_url: env().APP_URL,
      workspaces: workspaces.map((w) => ({ id: w.id, slug: w.slug, name: w.name, role: w.role, boards: boards.filter((b) => b.workspace_id === w.id).map((b) => ({ id: b.id, name: b.name })) })),
      recent: recentWithUrls.map((r) => ({ id: r.id, workspace_id: r.workspace_id, thumb_url: r.thumb_url, page_url: r.source_page_url, title: r.source_title, created_at: r.created_at })),
    }),
    req,
  );
});
