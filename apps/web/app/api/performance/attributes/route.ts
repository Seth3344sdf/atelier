import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { workspaceOnly, rangeFromParams } from "@/lib/performance/schemas";
import { attributes, writeNarrative } from "@/lib/performance/service";
import { memberFor, memberFromQuery } from "../_shared";

export const runtime = "nodejs";
export const maxDuration = 120;

/** The attribute table (with / without, pooled rates, significance) and the latest narrative. */
export const GET = route(async (req) => {
  const { user, workspaceId, params } = await memberFromQuery(req);
  return NextResponse.json(await attributes(user.id, workspaceId, rangeFromParams(params)));
});

/** Write the narrative from the table (Claude, or templated sentences). */
export const POST = route(async (req) => {
  const body = await parseBody(req, workspaceOnly);
  const { user } = await memberFor(body.workspace_id, "editor");
  return NextResponse.json(await writeNarrative(user.id, body.workspace_id, rangeFromParams(new URL(req.url).searchParams)));
});
