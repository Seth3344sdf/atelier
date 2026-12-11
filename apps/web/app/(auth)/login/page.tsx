import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { LoginForm } from "@/components/auth/login-form";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  const user = await getSessionUser();
  const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : "/app";
  if (user) redirect(safeNext);
  const e = env();
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-6">
      <Link href="/" className="font-serif text-2xl">Atelier</Link>
      <h1 className="mt-8 font-serif text-3xl">Sign in</h1>
      <p className="mt-1 text-sm text-muted-foreground">We’ll email you a magic link. New here? The same link creates your workspace.</p>
      {error && <p className="mt-4 rounded-md bg-danger/10 p-3 text-sm text-danger" role="alert">{error === "expired" ? "That link has expired or was already used." : error}</p>}
      <LoginForm
        next={safeNext}
        mode={e.authMode}
        supabaseUrl={e.NEXT_PUBLIC_SUPABASE_URL ?? null}
        supabaseAnonKey={e.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? null}
        showDevLink={e.NODE_ENV !== "production" && !e.RESEND_API_KEY}
      />
    </main>
  );
}
