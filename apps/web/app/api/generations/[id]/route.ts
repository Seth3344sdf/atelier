import { NextResponse } from "next/server";
import { route, uuidParam, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { readGenerations } from "@/lib/generations-read";
import { drain } from "@/lib/jobs";
import { env } from "@/lib/env";

export const runtime = "nodejs";

/** Status + outputs of one generation (RLS: workspace members only). */
export const GET = route(async (_req, ctx: { params: Promise<{ id: string }> }) => {
  const user = await apiUser();
  const id = uuidParam((await ctx.params).id);
  const [g] = await readGenerations(user.id, { id, limit: 1 });
  if (!g) throw notFound("Generation not found");
  if (env().jobsDriver === "inline" && (g.status === "queued" || g.status === "running")) void drain();
  return NextResponse.json(g);
});
