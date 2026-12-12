import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { listIntegrations } from "@/lib/performance/integrations/sync";
import { memberFromQuery } from "../_shared";

export const runtime = "nodejs";

/** The four platform cards: configured or not, connected or not, last sync. Never returns tokens. */
export const GET = route(async (req) => {
  const { user, workspaceId } = await memberFromQuery(req);
  return NextResponse.json({ integrations: await listIntegrations(user.id, workspaceId) });
});
