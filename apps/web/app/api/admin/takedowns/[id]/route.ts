import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam, badRequest } from "@/lib/http";
import { apiAdmin } from "@/lib/admin";
import { actionTakedown, rejectTakedown } from "@/lib/dmca";
import { serviceDb } from "@/lib/db";

export const runtime = "nodejs";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("remove"), asset_ids: z.array(z.string().uuid()).min(1).max(50), notes: z.string().max(2000).optional() }),
  z.object({ action: z.literal("reject"), notes: z.string().trim().min(3).max(2000) }),
]);

/** Remove the matching assets (email + strike + 3-strike suspension) or reject the notice. */
export const POST = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const admin = await apiAdmin();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, schema);
  const [n] = await serviceDb()<{ status: string }[]>`select status from takedown_notices where id = ${id}`;
  if (!n) throw badRequest("Notice not found");
  if (n.status !== "received") throw badRequest(`This notice was already ${n.status}`);
  if (body.action === "remove") return NextResponse.json(await actionTakedown(id, admin.id, body.asset_ids, body.notes));
  await rejectTakedown(id, admin.id, body.notes);
  return NextResponse.json({ ok: true });
});
