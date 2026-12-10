import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";

export const GET = route<{ params: Promise<{ id: string }> }>(async (_req, { params }) => {
  const user = await apiUser();
  const { ws } = await assertWorkspace(user, (await params).id, "viewer");
  return NextResponse.json({ credits: ws.credits_balance, plan: ws.plan });
});
