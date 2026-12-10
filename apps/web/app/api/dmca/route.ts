import { NextResponse } from "next/server";
import { dmcaSchema } from "@atelier/shared";
import { clientIp, parseBody, route } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { createTakedownNotice } from "@/lib/dmca";

export const POST = route(async (req) => {
  await rateLimit("dmca", clientIp(req));
  const body = await parseBody(req, dmcaSchema);
  const { id } = await createTakedownNotice(body, clientIp(req));
  return NextResponse.json({ id }, { status: 201 });
});
