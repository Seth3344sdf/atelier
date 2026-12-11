import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { LoginForm } from "@/components/auth/login-form";
import { Eclipse, Wordmark } from "@/components/ui/retro";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  const user = await getSessionUser();
  const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : "/app";
  if (user) redirect(safeNext);
  const e = env();
  return (
    <main className="grid min-h-screen md:grid-cols-2">
      <section className="relative hidden flex-col justify-between border-r border-border bg-white p-10 md:flex" aria-hidden>
        <Wordmark />
        <Eclipse className="mx-auto max-w-[420px]" />
        <p className="max-w-sm font-serif text-2xl leading-snug">Your taste, learned. Your visuals, on-brand.</p>
      </section>
      <section className="flex flex-col justify-center px-6 py-12">
        <div className="mx-auto w-full max-w-sm">
          <Link href="/" className="md:hidden" aria-label="Atelier home"><Wordmark /></Link>
          <h1 className="mt-10 font-serif text-3xl md:mt-0">Sign in</h1>
          <p className="mt-2 text-sm text-muted-foreground">We’ll email you a magic link. New here? The same link creates your workspace.</p>
          {error && <p className="mt-4 rounded-md bg-danger/10 p-3 text-sm text-danger" role="alert">{error === "expired" ? "That link has expired or was already used." : error}</p>}
          <LoginForm
            next={safeNext}
            mode={e.authMode}
            supabaseUrl={e.NEXT_PUBLIC_SUPABASE_URL ?? null}
            supabaseAnonKey={e.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? null}
            showDevLink={e.NODE_ENV !== "production" && !e.RESEND_API_KEY}
          />
        </div>
      </section>
    </main>
  );
}
