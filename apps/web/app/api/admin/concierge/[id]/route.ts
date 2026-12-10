import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam, badRequest } from "@/lib/http";
import { apiAdmin } from "@/lib/admin";
import { serviceDb } from "@/lib/db";
import { enqueue } from "@/lib/jobs";
import { sendInvite, workspaceSeedMeter } from "@/lib/concierge";
import { adjustCredits } from "@/lib/credits";
import { audit } from "@/lib/audit";
import { env } from "@/lib/env";

export const runtime = "nodejs";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("build"), force: z.boolean().default(false) }),
  z.object({ action: z.literal("invite"), email: z.string().trim().email().max(254) }),
  z.object({ action: z.literal("grant_credits"), credits: z.number().int().min(1).max(1000), reason: z.string().trim().min(3).max(120) }),
]);

export const POST = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const admin = await apiAdmin();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, schema);
  const [ws] = await serviceDb()<{ id: string; concierge_consent: string | null }[]>`select id, concierge_consent from workspaces where id = ${id}`;
  if (!ws) throw badRequest("Workspace not found");
  if (!ws.concierge_consent) throw badRequest("Not a concierge workspace (no consent on record)");

  if (body.action === "build") {
    const meter = await workspaceSeedMeter(id);
    if (meter.percent < 100 && !body.force) throw badRequest(`Seed is ${meter.percent}% complete. Upload more, or build anyway.`);
    const jobId = await enqueue("conciergeBuild", { workspaceId: id, adminId: admin.id }, id);
    await audit({ workspaceId: id, actorId: admin.id, action: "concierge.build", meta: { jobId, force: body.force } });
    return NextResponse.json({ job_id: jobId }, { status: 202 });
  }
  if (body.action === "invite") {
    const url = await sendInvite({ workspaceId: id, email: body.email.toLowerCase(), role: "owner", invitedBy: admin.id, kind: "concierge" });
    const dev = !env().RESEND_API_KEY && env().NODE_ENV !== "production";
    return NextResponse.json({ ok: true, ...(dev ? { dev_invite_url: url } : {}) });
  }
  const balance = await adjustCredits(id, body.credits, `grant:admin:${body.reason.replace(/[^a-z0-9_-]+/gi, "_").slice(0, 40)}`);
  await audit({ workspaceId: id, actorId: admin.id, action: "credits.granted", meta: { credits: body.credits, reason: body.reason } });
  return NextResponse.json({ balance });
});
