import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { serviceDb } from "@/lib/db";
import { workspaceOnly } from "@/lib/performance/schemas";
import { autoLink } from "@/lib/performance/repo";
import { memberFor } from "../_shared";

export const runtime = "nodejs";

/** Run the automatic matcher again over every unlinked ad (after uploading the images, say). */
export const POST = route(async (req) => {
  const body = await parseBody(req, workspaceOnly);
  await memberFor(body.workspace_id, "editor");
  const linked = await autoLink(serviceDb(), body.workspace_id);
  return NextResponse.json({ linked });
});
