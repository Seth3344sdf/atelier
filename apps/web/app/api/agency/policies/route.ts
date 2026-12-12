import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { serviceDb } from "@/lib/db";
import { getPolicies, updatePolicies, policiesPatchSchema, MAX_LINK_DAYS, DEFAULT_LINK_DAYS } from "@/lib/agency/policies";
import { isAdminMember } from "@/lib/members";

export const runtime = "nodejs";

/** Workspace policies. Any member can read them; owners and administrators change them. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  const people = await serviceDb()<{ id: string; name: string; title: string | null; role: string }[]>`
    select m.user_id as id, coalesce(nullif(p.full_name, ''), p.email, 'A member') as name, m.title, m.role
    from workspace_members m left join profiles p on p.id = m.user_id
    where m.workspace_id = ${workspaceId} and m.role in ('owner','editor') order by m.created_at`;
  return NextResponse.json({
    policies: await getPolicies(workspaceId),
    can_manage: await isAdminMember(workspaceId, user.id),
    approver_candidates: people,
    limits: { max_link_days: MAX_LINK_DAYS, default_link_days: DEFAULT_LINK_DAYS },
  });
});

export const PATCH = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, policiesPatchSchema.extend({ workspace_id: z.string().uuid() }));
  await assertWorkspace(user, body.workspace_id, "viewer");
  const { workspace_id, ...patch } = body;
  return NextResponse.json({ policies: await updatePolicies(workspace_id, user.id, patch) });
});
