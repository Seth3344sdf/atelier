import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { checkExport, exportCheckRequestSchema } from "@/lib/director/insights";

export const runtime = "nodejs";

/** At most three suggestions before an export. Computed from the files; costs nothing and never blocks the export. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, exportCheckRequestSchema);
  await assertWorkspace(user, body.workspace_id, "viewer");
  await rateLimit("default", user.id);
  return NextResponse.json(await checkExport(user.id, body));
});
