import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Wordmark } from "@/components/ui/wordmark";

/** The frame around the public Taste DNA pages: a wordmark, at most one action, a quiet footer. */
export function DnaShell({ children, cta }: { children: React.ReactNode; cta?: { href: string; label: string } | null }) {
  return (
    <div className="min-h-screen bg-background">
      <header className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 md:px-8">
        <Link href="/" aria-label="Atelier home"><Wordmark /></Link>
        {cta && <Link href={cta.href} className={buttonVariants({ variant: "outline", size: "sm" })} data-testid="dna-header-cta">{cta.label}</Link>}
      </header>
      {children}
      <footer className="mx-auto mt-24 flex max-w-6xl flex-wrap justify-between gap-3 border-t border-border px-5 py-8 text-[13px] text-muted-foreground md:px-8">
        <p>Atelier · AI with your taste.</p>
        <nav className="flex flex-wrap gap-5">
          <Link href="/quiz" className="hover:text-ink">Take the quiz</Link>
          <Link href="/credits" className="hover:text-ink">Image credits</Link>
          <Link href="/privacy" className="hover:text-ink">Privacy</Link>
        </nav>
      </footer>
    </div>
  );
}

export function Unavailable({ title, text, action }: { title: string; text: string; action?: { href: string; label: string } }) {
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col items-start justify-center px-5 md:px-8" data-testid="dna-unavailable">
      <p className="eyebrow text-muted-foreground">Taste DNA</p>
      <h1 className="mt-4 font-serif text-[44px] leading-[1.02] md:text-[60px]">{title}</h1>
      <p className="mt-4 text-[16px] leading-relaxed text-muted-foreground">{text}</p>
      {action && <Link href={action.href} className={buttonVariants({ variant: "accent", size: "lg" }) + " mt-8"}>{action.label}</Link>}
    </main>
  );
}
