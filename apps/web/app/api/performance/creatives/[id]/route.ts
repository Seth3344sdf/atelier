import { NextResponse } from "next/server";
import { route, notFound, uuidParam } from "@/lib/http";
import { creativeDetail } from "@/lib/performance/service";
import { memberFromQuery } from "../../_shared";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** One creative: daily series, fatigue with its rule, the three signals, and the estimate status. */
export const GET = route<Ctx>(async (req, { params }) => {
  const id = uuidParam((await params).id);
  const { user, workspaceId } = await memberFromQuery(req);
  const d = await creativeDetail(user.id, workspaceId, id);
  if (!d) throw notFound("Creative not found");
  return NextResponse.json(d);
});
