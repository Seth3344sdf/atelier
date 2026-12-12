import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { audit } from "@/lib/audit";
import { listSignals, setSignalExcluded } from "@/lib/taste/insights";
import { query, tasteContext } from "../_shared";

export const runtime = "nodejs";

/** The most recent interactions a profile has recorded, with what each is worth and whether it is kept out of learning. */
export const GET = route(async (req) => {
  const q = query(req);
  const { user, workspaceId, track } = await tasteContext(q, "viewer");
  return NextResponse.json(await listSignals(user.id, workspaceId, track, Number(q.p.get("limit")) || 40));
});

const schema = z.object({ workspace_id: uuid, signal_id: uuid, excluded: z.boolean() });

/** Keep one interaction out of learning, or let it back in. */
export const PATCH = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await setSignalExcluded(user.id, body.workspace_id, body.signal_id, body.excluded);
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: body.excluded ? "taste.signal_exclude" : "taste.signal_include", targetType: "taste_signal", targetId: body.signal_id });
  return NextResponse.json({ ok: true });
});
