import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { asUser } from "@/lib/db";
import { importSchema } from "@/lib/performance/schemas";
import { commitImport } from "@/lib/performance/import";
import { memberFor, memberFromQuery } from "../_shared";

export const runtime = "nodejs";
export const maxDuration = 120;

/** Store a CSV export. Re-importing the same file overwrites the same rows. */
export const POST = route(async (req) => {
  const body = await parseBody(req, importSchema);
  const { user } = await memberFor(body.workspace_id, "editor");
  await rateLimit("import", user.id);
  const r = await commitImport(user.id, body);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "performance.import", targetId: r.import_id, meta: { platform: r.platform, rows: r.rows_imported, creatives: r.creatives, linked: r.linked } });
  return NextResponse.json(r);
});

/** Import history. */
export const GET = route(async (req) => {
  const { user, workspaceId } = await memberFromQuery(req);
  const imports = await asUser(user.id, (tx) => tx`
    select id, platform, source, file_name, rows_total, rows_imported, rows_skipped, creatives_touched, creatives_linked, created_at
    from ad_imports where workspace_id = ${workspaceId} order by created_at desc limit 20`);
  return NextResponse.json({ imports });
});
