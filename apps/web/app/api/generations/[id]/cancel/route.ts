import { NextResponse } from "next/server";
import { route, uuidParam, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { asUser } from "@/lib/db";
import { assertWorkspace } from "@/lib/workspace";
import { cancelGeneration } from "@/lib/generation";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

/** Cancel a generation that has not finished: its reserved credits are refunded and its result is discarded. */
export const POST = route(async (_req, ctx: { params: Promise<{ id: string }> }) => {
  const user = await apiUser();
  const id = uuidParam((await ctx.params).id);
  const [g] = await asUser(user.id, (tx) => tx<{ workspace_id: string }[]>`select workspace_id from generations where id = ${id}`);
  if (!g) throw notFound("Generation not found");
  await assertWorkspace(user, g.workspace_id, "editor");
  const cancelled = await cancelGeneration(g.workspace_id, id);
  if (cancelled) await audit({ workspaceId: g.workspace_id, actorId: user.id, action: "generation.cancel", targetId: id });
  return NextResponse.json({ ok: true, cancelled });
});
