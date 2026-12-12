import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { listNotifications, markNotificationsRead } from "@/lib/reviews/feedback";

export const runtime = "nodejs";

/** In-app notifications for a workspace (client comments and decisions), newest first. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const workspaceId = new URL(req.url).searchParams.get("workspace_id");
  if (!workspaceId) throw badRequest("workspace_id required");
  await assertWorkspace(user, workspaceId, "viewer");
  const notifications = await listNotifications(user.id, workspaceId);
  return NextResponse.json({ notifications, unread: notifications.filter((n) => !n.read).length });
});

/** Mark everything read for the caller. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, z.object({ workspace_id: z.string().uuid() }));
  await assertWorkspace(user, body.workspace_id, "viewer");
  await markNotificationsRead(user.id, body.workspace_id);
  return NextResponse.json({ ok: true });
});
