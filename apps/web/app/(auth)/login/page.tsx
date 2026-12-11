import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { LoginForm } from "@/components/auth/login-form";
import { Wordmark } from "@/components/ui/wordmark";
import { plate } from "@/lib/plates";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  const user = await getSessionUser();
  const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : "/app";
  if (user) redirect(safeNext);
  const e = env();
  return (
    <main className="grid min-h-screen md:grid-cols-2">
      <section className="relative hidden overflow-hidden border-r border-border bg-black md:block" aria-hidden>
        <img src={plate("chrome-earth").src} alt="" className="absolute inset-0 h-full w-full object-contain p-10" />
        <div className="relative flex h-full flex-col justify-between p-10">
          <Wordmark />
          <div>
            <p className="eyebrow text-muted-foreground">NASA photograph × liquid chrome</p>
            <p className="text-chrome mt-3 max-w-sm font-serif text-[36px] leading-[1.06]">Your taste, learned. Your visuals, <em className="text-holo">on brand.</em></p>
          </div>
        </div>
      </section>
      <section className="flex flex-col justify-center px-6 py-12">
        <div className="mx-auto w-full max-w-sm">
          <Link href="/" className="md:hidden" aria-label="Atelier home"><Wordmark /></Link>
          <h1 className="text-chrome mt-10 font-serif text-[48px] leading-none md:mt-0">Sign in</h1>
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
