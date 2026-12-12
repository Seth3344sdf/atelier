import { badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace, type Role } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";

/** Signed-in member of the workspace named in ?workspace_id=, rate-limited. */
export async function memberFromQuery(req: Request, min: Role = "viewer") {
  const user = await apiUser();
  const params = new URL(req.url).searchParams;
  const workspaceId = params.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  const { ws, role } = await assertWorkspace(user, workspaceId, min);
  await rateLimit("default", user.id);
  return { user, workspaceId, ws, role, params };
}

export async function memberFor(workspaceId: string, min: Role = "editor") {
  const user = await apiUser();
  const { ws, role } = await assertWorkspace(user, workspaceId, min);
  await rateLimit("default", user.id);
  return { user, ws, role };
}
