import { NextResponse } from "next/server";
import { route, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser } from "@/lib/db";
import { drain } from "@/lib/jobs";
import { env } from "@/lib/env";

/** Job progress for a workspace (onboarding "Building your taste…", library processing badges). */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  if (env().jobsDriver === "inline") void drain();
  const rows = await asUser(user.id, (tx) => tx<{ type: string; status: string; n: number }[]>`
    select type, status, count(*)::int as n from jobs where workspace_id = ${workspaceId} and created_at > now() - interval '1 day'
    group by type, status`);
  const [taste] = await asUser(user.id, (tx) => tx<{ version: number; created_at: Date }[]>`
    select version, created_at from taste_profiles where workspace_id = ${workspaceId} and is_active`);
  return NextResponse.json({ jobs: rows, taste: taste ?? null });
});
