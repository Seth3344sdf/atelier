import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser } from "@/lib/db";
import { audit } from "@/lib/audit";
import { PLANS } from "@atelier/shared";
import { effectivePlan, usage } from "@/lib/plan-limits";

export const runtime = "nodejs";

/** Settings → General: name, showcase opt-in, usage against plan limits. */
export const GET = route(async (_req, ctx: { params: Promise<{ id: string }> }) => {
  const user = await apiUser();
  const id = uuidParam((await ctx.params).id);
  const { ws, role } = await assertWorkspace(user, id, "viewer");
  const [row] = await asUser(user.id, (tx) => tx<{ opt_in_showcase: boolean }[]>`select opt_in_showcase from workspaces where id = ${id}`);
  const [eff, u] = await Promise.all([effectivePlan(id), usage(id)]);
  const p = PLANS[eff];
  return NextResponse.json({
    id: ws.id, name: ws.name, slug: ws.slug, role, plan: ws.plan, effective_plan: eff,
    opt_in_showcase: row?.opt_in_showcase ?? false,
    usage: u, limits: { assets: p.maxAssets, boards: p.maxBoards, seats: p.maxSeats },
  });
});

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
