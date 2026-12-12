import { NextResponse } from "next/server";
import { route, parseBody } from "@/lib/http";
import { importSchema } from "@/lib/performance/schemas";
import { previewImport } from "@/lib/performance/import";
import { memberFor } from "../../_shared";

export const runtime = "nodejs";

/** Read a CSV and say what was recognised. Nothing is stored. */
export const POST = route(async (req) => {
  const body = await parseBody(req, importSchema);
  await memberFor(body.workspace_id, "editor");
  return NextResponse.json(previewImport(body));
});
