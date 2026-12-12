import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { overview } from "@/lib/performance/service";
import { rangeFromParams } from "@/lib/performance/schemas";
import { memberFromQuery } from "./_shared";

export const runtime = "nodejs";

/** Totals, every creative with CAC / ROAS / fatigue / the three signals, and the next experiment. */
export const GET = route(async (req) => {
  const { user, workspaceId, params } = await memberFromQuery(req);
  return NextResponse.json(await overview(user.id, workspaceId, rangeFromParams(params)));
});
