import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { activityCsv, activityQuerySchema, listActivity } from "@/lib/agency/activity";
import { assertWorkspaceAdmin } from "@/lib/agency/policies";

export const runtime = "nodejs";

/** The workspace activity log. Owners and administrators. ?format=csv downloads up to 5,000 rows for the same filters. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const sp = new URL(req.url).searchParams;
  const csv = sp.get("format") === "csv";
  const q = activityQuerySchema.parse({ ...Object.fromEntries(sp), ...(csv ? { limit: 5000 } : {}) });
  await assertWorkspace(user, q.workspace_id, "viewer");
  await assertWorkspaceAdmin(q.workspace_id, user.id);
  const out = await listActivity(q);
  if (!csv) return NextResponse.json(out);
  return new NextResponse(activityCsv(out.entries), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="activity-${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "no-store" },
  });
});
