import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser } from "@/lib/db";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";

const patchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  opt_in_showcase: z.boolean().optional(),
});

/** Rename / showcase opt-in. Owner only (enforced again by the workspaces_update RLS policy). */
export const PATCH = route(async (req, ctx: { params: Promise<{ id: string }> }) => {
  const user = await apiUser();
  const id = uuidParam((await ctx.params).id);
  const body = await parseBody(req, patchSchema);
  await assertWorkspace(user, id, "owner");
  await asUser(user.id, async (tx) => {
    if (body.name !== undefined) await tx`update workspaces set name = ${body.name} where id = ${id}`;
    if (body.opt_in_showcase !== undefined) await tx`update workspaces set opt_in_showcase = ${body.opt_in_showcase} where id = ${id}`;
  });
  await audit({ workspaceId: id, actorId: user.id, action: "workspace.updated", meta: body });
  return NextResponse.json({ ok: true });
});
