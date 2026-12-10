import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { issueExtensionToken } from "@/lib/extension";
import { audit } from "@/lib/audit";
import { asUser } from "@/lib/db";

export const runtime = "nodejs";

const schema = z.object({ label: z.string().max(80).default("Chrome extension") });

/**
 * Called by the signed-in web app (cookie session) on /extension/connect.
 * Returns a scoped token that the page hands to the extension via
 * chrome.runtime.sendMessage (externally_connectable). Never the user's password or cookies.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  await rateLimit("auth", `ext:${user.id}`);
  const body = await parseBody(req, schema);
  const t = await issueExtensionToken(user.id, body.label);
  await audit({ workspaceId: null, actorId: user.id, action: "extension.token_issued", meta: { tokenId: t.id } });
  return NextResponse.json({ token: t.token, id: t.id });
});

/** List the user's tokens (settings → integrations). */
export const GET = route(async () => {
  const user = await apiUser();
  const tokens = await asUser(user.id, (tx) => tx<{ id: string; label: string | null; created_at: Date; last_used_at: Date | null; revoked_at: Date | null }[]>`
    select id, label, created_at, last_used_at, revoked_at from extension_tokens where user_id = ${user.id} order by created_at desc limit 50`);
  return NextResponse.json({ tokens });
});
