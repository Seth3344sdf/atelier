import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { createDocument, documentRequestSchema, listDocuments } from "@/lib/director/store";

export const runtime = "nodejs";
export const maxDuration = 120;

const query = z.object({ workspace_id: z.string().uuid(), campaign_id: z.string().uuid().optional(), kind: z.enum(["shoot_brief", "strategy", "set_review"]).optional() });

/** The director's documents for a workspace, or for one campaign. */
export const GET = route(async (req) => {
  const user = await apiUser();
  const q = query.parse(Object.fromEntries(new URL(req.url).searchParams));
  await assertWorkspace(user, q.workspace_id, "viewer");
  return NextResponse.json({ documents: await listDocuments(user.id, { workspaceId: q.workspace_id, campaignId: q.campaign_id, kind: q.kind }) });
});

/** Write a photoshoot brief or a campaign's creative strategy from a direction. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, documentRequestSchema.extend({ workspace_id: z.string().uuid() }));
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  const doc = await createDocument(user.id, body);
  return NextResponse.json({ id: doc.id, kind: doc.kind, source: doc.source, title: doc.title }, { status: 201 });
});
