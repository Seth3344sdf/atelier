import { route, uuidParam } from "@/lib/http";
import { exportPlan } from "@/lib/performance/actions";
import { memberFromQuery } from "../../../_shared";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** The plan as a CSV to set up by hand in the ad platform. */
export const GET = route<Ctx>(async (req, { params }) => {
  const id = uuidParam((await params).id);
  const { user, workspaceId } = await memberFromQuery(req, "editor");
  const { name, csv } = await exportPlan(user.id, workspaceId, id);
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
});
