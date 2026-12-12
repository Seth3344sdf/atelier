import { NextResponse } from "next/server";
import { route, parseBody, notFound } from "@/lib/http";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { workspaceOnly } from "@/lib/performance/schemas";
import { disconnect, isIntegrationPlatform, syncConnection } from "@/lib/performance/integrations/sync";
import { memberFor, memberFromQuery } from "../../../_shared";

export const runtime = "nodejs";
export const maxDuration = 300;
type Ctx = { params: Promise<{ platform: string }> };

/** Pull the last 30 days of ad-level daily results now. The page calls this when the last sync is older than a day. */
export const POST = route<Ctx>(async (req, { params }) => {
  const platform = (await params).platform;
  if (!isIntegrationPlatform(platform)) throw notFound();
  const body = await parseBody(req, workspaceOnly);
  const { user } = await memberFor(body.workspace_id, "editor");
  await rateLimit("import", user.id);
  return NextResponse.json(await syncConnection(body.workspace_id, platform, user.id));
});

/** Disconnect: deletes the stored tokens. Imported results stay. */
export const DELETE = route<Ctx>(async (req, { params }) => {
  const platform = (await params).platform;
  if (!isIntegrationPlatform(platform)) throw notFound();
  const { user, workspaceId } = await memberFromQuery(req, "owner");
  await disconnect(workspaceId, platform);
  await audit({ workspaceId, actorId: user.id, action: "performance.disconnect", meta: { platform } });
  return NextResponse.json({ ok: true });
});
