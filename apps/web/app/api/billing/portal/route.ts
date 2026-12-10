import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { createPortal } from "@/lib/billing";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  const user = await apiUser();
  const { workspace_id } = await parseBody(req, z.object({ workspace_id: z.string().uuid() }));
  const { ws } = await assertWorkspace(user, workspace_id, "owner");
  return NextResponse.json({ url: await createPortal(ws) });
});
