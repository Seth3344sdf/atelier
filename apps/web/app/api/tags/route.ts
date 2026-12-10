import { NextResponse } from "next/server";
import { route, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser } from "@/lib/db";

export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  const rows = await asUser(user.id, (tx) => tx<{ name: string; n: number }[]>`
    select t.name, count(at.asset_id)::int as n from tags t join asset_tags at on at.tag_id = t.id
    join assets a on a.id = at.asset_id and a.status = 'active'
    where t.workspace_id = ${workspaceId} group by t.name order by n desc, t.name limit 60`);
  return NextResponse.json({ tags: rows });
});
