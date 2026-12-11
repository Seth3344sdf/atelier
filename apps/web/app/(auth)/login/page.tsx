import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { LoginForm } from "@/components/auth/login-form";
import { Wordmark } from "@/components/ui/wordmark";
import { photo } from "@/lib/marketing-photos";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  const user = await getSessionUser();
  const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : "/app";
  if (user) redirect(safeNext);
  const e = env();
  return (
    <main className="grid min-h-screen md:grid-cols-2">
      <section className="relative hidden overflow-hidden md:block" aria-hidden>
        <img src={photo("votive").src} alt="" className="absolute inset-0 h-full w-full object-cover" />
        <div className="absolute inset-0 bg-gradient-to-b from-black/25 via-transparent to-black/60" />
        <div className="relative flex h-full flex-col justify-between p-10 text-white">
          <Wordmark className="text-white" />
          <p className="max-w-sm font-serif text-[34px] leading-[1.08]">Your taste, learned. Your visuals, <em>on brand.</em></p>
        </div>
      </section>
      <section className="flex flex-col justify-center px-6 py-12">
        <div className="mx-auto w-full max-w-sm">
          <Link href="/" className="md:hidden" aria-label="Atelier home"><Wordmark /></Link>
          <h1 className="mt-10 font-serif text-[44px] leading-none md:mt-0">Sign in</h1>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">We’ll email you a magic link. New here? The same link creates your workspace.</p>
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
