import { NextResponse } from "next/server";
import { z } from "zod";
import { uuid } from "@atelier/shared";
import { route, parseBody } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { assertWorkspace } from "@/lib/workspace";
import { rateLimit } from "@/lib/rate-limit";
import { asUser } from "@/lib/db";
import { predictDraftPick, storedDraftPrediction } from "@/lib/taste/predict";

export const runtime = "nodejs";
export const maxDuration = 120;

const schema = z.object({ workspace_id: uuid, generation_id: uuid, claude: z.boolean().optional() });

/**
 * Which draft of a generation Atelier expects the person to pick. Stored once, before the pick;
 * later calls return the stored prediction. `prediction` is null when the generation has fewer
 * than two drafts, used no taste profile, or a pick was already made.
 */
export const POST = route(async (req) => {
  const user = await apiUser();
  const body = await parseBody(req, schema);
  await assertWorkspace(user, body.workspace_id, "viewer");
  // The generation must be visible to this person (its taste version may belong to someone's personal profile).
  const seen = await asUser(user.id, (tx) => tx<{ id: string }[]>`
    select g.id from generations g left join taste_profiles p on p.id = g.taste_profile_id
    where g.id = ${body.generation_id} and g.workspace_id = ${body.workspace_id} and (g.taste_profile_id is null or p.id is not null)`);
  if (!seen[0]) return NextResponse.json({ prediction: null });
  if (body.claude) await rateLimit("generate", user.id);
  const prediction = (await storedDraftPrediction(body.workspace_id, body.generation_id))
    ?? (await predictDraftPick({ workspaceId: body.workspace_id, generationId: body.generation_id, userId: user.id, claude: body.claude }));
  return NextResponse.json({ prediction });
});
