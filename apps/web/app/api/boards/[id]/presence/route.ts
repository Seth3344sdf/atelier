import { NextResponse } from "next/server";
import { z } from "zod";
import { route, parseBody, uuidParam } from "@/lib/http";
import { apiUser } from "@/lib/api-auth";
import { getBoard, touchPresence } from "@/lib/boards";

export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

const schema = z.object({
  cursor: z.object({ x: z.number().finite(), y: z.number().finite() }).nullable(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
});

/** Polling presence fallback used when Supabase Realtime isn't configured. */
export const POST = route<Ctx>(async (req, { params }) => {
  const user = await apiUser();
  const id = uuidParam((await params).id);
  const body = await parseBody(req, schema);
  await getBoard(user.id, id); // RLS: must be able to read the board
  const others = touchPresence(id, { userId: user.id, name: user.email.split("@")[0] ?? "someone", color: body.color, cursor: body.cursor });
  return NextResponse.json({ others });
});
