import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam } from "@/lib/http";
import { apiAdmin, setSuspended } from "@/lib/admin";

export const runtime = "nodejs";

const schema = z.object({ suspended: z.boolean(), reason: z.string().max(500).optional() });

export const PATCH = route<{ params: Promise<{ id: string }> }>(async (req, { params }) => {
  const admin = await apiAdmin();
  const body = await parseBody(req, schema);
  await setSuspended(uuidParam((await params).id), body.suspended, admin.id, body.reason);
  return NextResponse.json({ ok: true });
});
