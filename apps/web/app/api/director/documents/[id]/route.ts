import { NextResponse } from "next/server";
import { route, uuidParam, notFound } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { getDocument } from "@/lib/director/store";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

/** One document, read through Row Level Security, with the reference images it may show. */
export const GET = route<Ctx>(async (_req, { params }) => {
  const user = await apiUser();
  const doc = await getDocument(user.id, uuidParam((await params).id));
  if (!doc) throw notFound("Document not found");
  return NextResponse.json(doc);
});
