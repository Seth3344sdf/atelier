import Link from "next/link";
import { getSessionUser } from "@/lib/auth/session";
import { buttonVariants } from "@/components/ui/button";
import { Wordmark } from "@/components/ui/wordmark";

export async function MarketingHeader() {
  const user = await getSessionUser().catch(() => null);
  return (
    <header className="sticky top-0 z-40 border-b border-transparent bg-background/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
        <Link href="/" aria-label="Atelier home"><Wordmark /></Link>
        <nav className="flex items-center gap-6 text-sm">
          <Link href="/pricing" className="text-muted-foreground hover:text-ink">Pricing</Link>
          <Link href="/copyright" className="hidden text-muted-foreground hover:text-ink sm:inline">Copyright</Link>
          {user ? (
            <Link href="/app" className={buttonVariants({ variant: "outline", size: "sm" })}>Open app</Link>
          ) : (
            <Link href="/login" className={buttonVariants({ variant: "outline", size: "sm" })}>Sign in</Link>
          )}
        </nav>
      </div>
    </header>
  );
}

export function MarketingFooter() {
  return (
    <footer className="mt-24 border-t border-border py-10 text-sm text-muted-foreground">
      <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-4 px-6">
        <p><span className="font-serif text-[22px] leading-tight text-ink">Atelier</span> <span className="ml-3">© {new Date().getFullYear()} · Your workspace is private by default.</span></p>
        <nav className="flex flex-wrap items-center gap-5">
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/copyright">Copyright & DMCA</Link>
          <Link href="/credits">Sources and credits</Link>
        </nav>
      </div>
    </footer>
  );
}
