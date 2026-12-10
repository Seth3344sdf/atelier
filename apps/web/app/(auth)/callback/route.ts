import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { consumeMagicLink } from "@/lib/auth/magic-link";
import { setSessionCookie } from "@/lib/auth/session";
import { supabaseServer } from "@/lib/supabase/server";

function safeNext(n: string | null): string {
  return n && n.startsWith("/") && !n.startsWith("//") ? n : "/app";
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const next = safeNext(url.searchParams.get("next"));
  const base = env().APP_URL;
  if (env().authMode === "supabase") {
    const code = url.searchParams.get("code");
    if (code) {
      const supabase = await supabaseServer();
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) return NextResponse.redirect(new URL(next, base));
    }
    return NextResponse.redirect(new URL("/login?error=expired", base));
  }
  const token = url.searchParams.get("token");
  const user = token ? await consumeMagicLink(token) : null;
  if (!user) return NextResponse.redirect(new URL("/login?error=expired", base));
  await setSessionCookie(user.id, user.email);
  return NextResponse.redirect(new URL(safeNext(user.next), base));
}
