import { NextResponse } from "next/server";
import { z } from "zod";
import { parseBody, route, badRequest } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { asUser } from "@/lib/db";

function weekStart(d = new Date()): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
}

export const GET = route(async (req) => {
  const user = await apiUser();
  const wsId = new URL(req.url).searchParams.get("workspace_id");
  if (!wsId) throw badRequest("workspace_id required");
  const { ws } = await assertWorkspace(user, wsId, "viewer");
  if (!ws.founding_member) return NextResponse.json({ due: false });
  const rows = await asUser(user.id, (tx) => tx`select 1 from feedback_responses where workspace_id = ${ws.id} and user_id = ${user.id} and week_start = ${weekStart()}`);
  return NextResponse.json({ due: rows.length === 0 && Date.now() - ws.created_at.getTime() > 3 * 86400_000 });
});

const schema = z.object({ workspace_id: z.string().uuid(), score: z.number().int().min(1).max(10).nullable(), message: z.string().max(2000).default("") });

export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "viewer");
  await asUser(user.id, (tx) => tx`insert into feedback_responses (workspace_id, user_id, week_start, score, message)
    values (${body.workspace_id}, ${user.id}, ${weekStart()}, ${body.score}, ${body.message})
    on conflict (workspace_id, user_id, week_start) do update set score = excluded.score, message = excluded.message`);
  return NextResponse.json({ ok: true });
});
