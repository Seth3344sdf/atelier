import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { contextQuerySchema, directorContext } from "@/lib/director/insights";

export const runtime = "nodejs";

/** What the director knows about the place it was opened from: the board, campaign or image, the profile, the clients. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const q = contextQuerySchema.parse(Object.fromEntries(new URL(req.url).searchParams));
  await assertWorkspace(user, q.workspace_id, "viewer");
  return NextResponse.json(await directorContext(user.id, q));
});
