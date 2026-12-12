import { uuid } from "@atelier/shared";
import { badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace, type Role } from "@/lib/workspace";
import { resolveTrack } from "@/lib/taste/tracks";

/** The signed-in person, the workspace they may act in, and the taste track they asked for (the default brand track when none). */
export async function tasteContext(input: { workspaceId: string | null | undefined; trackId?: string | null }, min: Role) {
  const user = await apiUser();
  const workspaceId = input.workspaceId ?? "";
  await assertWorkspace(user, workspaceId, min);
  if (input.trackId && !uuid.safeParse(input.trackId).success) throw badRequest("track_id is not valid");
  const track = await resolveTrack(workspaceId, input.trackId || null, user.id);
  return { user, workspaceId, track };
}

export function query(req: Request) {
  const p = new URL(req.url).searchParams;
  return { p, workspaceId: p.get("workspace_id"), trackId: p.get("track_id") };
}
