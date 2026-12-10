import { NextResponse } from "next/server";
import { route, uuidParam, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { readExports } from "@/lib/export-pipeline";
import { drain } from "@/lib/jobs";
import { env } from "@/lib/env";

export const runtime = "nodejs";

/** Status, per-file results (size, crop/expand, subject visible) and a 1-hour signed download URL. */
export const GET = route(async (_req, ctx: { params: Promise<{ id: string }> }) => {
  const user = await apiUser();
  const id = uuidParam((await ctx.params).id);
  const [ex] = await readExports(user.id, { id, limit: 1 });
  if (!ex) throw notFound("Export not found");
  if (env().jobsDriver === "inline" && (ex.status === "queued" || ex.status === "running")) void drain();
  return NextResponse.json(ex);
});
