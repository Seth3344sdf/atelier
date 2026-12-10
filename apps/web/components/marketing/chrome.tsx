import Link from "next/link";
import { getSessionUser } from "@/lib/auth/session";

export async function MarketingHeader() {
  const user = await getSessionUser().catch(() => null);
  return (
    <header className="border-b bg-background/80 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-6">
        <Link href="/" className="font-serif text-xl tracking-tight">Atelier</Link>
        <nav className="flex items-center gap-5 text-sm">
          <Link href="/pricing" className="hover:underline">Pricing</Link>
          <Link href="/copyright" className="hover:underline">Copyright</Link>
          {user ? (
            <Link href="/app" className="rounded-md bg-primary px-3 py-1.5 text-primary-foreground">Open app</Link>
          ) : (
            <Link href="/login" className="rounded-md bg-primary px-3 py-1.5 text-primary-foreground">Sign in</Link>
          )}
        </nav>
      </div>
    </header>
  );
}

export function MarketingFooter() {
  return (
    <footer className="mt-24 border-t py-10 text-sm text-muted-foreground">
      <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-4 px-6">
        <p>© {new Date().getFullYear()} Atelier. Your workspace is private by default.</p>
        <nav className="flex gap-4">
          <Link href="/terms">Terms</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/copyright">Copyright & DMCA</Link>
        </nav>
      </div>
    </footer>
  );
}
