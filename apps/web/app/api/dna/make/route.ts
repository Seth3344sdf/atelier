import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { audit } from "@/lib/audit";
import { startMake } from "@/lib/dna/make";
import { MAKE_KINDS, NOTE_MAX } from "@/lib/dna/make-kinds";

export const runtime = "nodejs";

const schema = z.object({ workspace_id: uuid, kind: z.enum(MAKE_KINDS), note: z.string().trim().max(NOTE_MAX).nullish() });

/** Make four drafts from your taste (home, fashion, magazine cover or brand identity). Uses credits like any generation. */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "editor");
  await rateLimit("generate", user.id);
  const out = await startMake({ userId: user.id, workspaceId: body.workspace_id, kind: body.kind, note: body.note ?? null });
  await audit({ workspaceId: body.workspace_id, actorId: user.id, action: "generation.start", targetId: out.generations[0]!.id, meta: { source: "dna_make", kind: body.kind, credits: out.credits } });
  return NextResponse.json(out, { status: 202 });
});
