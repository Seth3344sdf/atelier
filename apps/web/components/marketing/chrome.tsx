import Link from "next/link";
import { getSessionUser } from "@/lib/auth/session";
import { buttonVariants } from "@/components/ui/button";
import { Wordmark } from "@/components/ui/retro";

export async function MarketingHeader() {
  const user = await getSessionUser().catch(() => null);
  return (
    <header className="sticky top-0 z-40 bg-background/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
        <Link href="/" aria-label="Atelier home"><Wordmark /></Link>
        <nav className="flex items-center gap-6 text-sm">
          <Link href="/pricing" className="text-muted-foreground hover:text-ink">Pricing</Link>
          <Link href="/copyright" className="text-muted-foreground hover:text-ink">Copyright</Link>
          {user ? (
            <Link href="/app" className={buttonVariants({ size: "sm" })}>Open app</Link>
          ) : (
            <Link href="/login" className={buttonVariants({ size: "sm" })}>Sign in</Link>
          )}
        </nav>
      </div>
    </header>
  );
}

export function MarketingFooter() {
  return (
    <footer className="mt-28 border-t border-border py-10 text-sm text-muted-foreground">
      <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-4 px-6">
        <p>© {new Date().getFullYear()} Atelier · Your workspace is private by default.</p>
        <nav className="flex items-center gap-4">
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/copyright">Copyright & DMCA</Link>
        </nav>
      </div>
    </footer>
  );
}
