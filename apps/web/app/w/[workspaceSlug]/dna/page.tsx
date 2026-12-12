import Link from "next/link";
import { requireWorkspace } from "@/lib/workspace";
import { listTracks } from "@/lib/taste/tracks";
import { latestSessionFor } from "@/lib/dna/sessions";
import { listCodes } from "@/lib/dna/codes";
import { monthKey } from "@/lib/dna/recap-logic";
import { leanLine } from "@/lib/dna/cards";
import { publicImages } from "@/lib/dna/quiz-set";
import { buttonVariants } from "@/components/ui/button";
import { CodesPanel } from "@/components/dna/codes-panel";

export const metadata = { title: "Taste DNA · Atelier" };
export const dynamic = "force-dynamic";

export default async function DnaHub({ params }: { params: Promise<{ workspaceSlug: string }> }) {
  const { workspaceSlug } = await params;
  const { user, ws, role } = await requireWorkspace(workspaceSlug);
  const canEdit = role !== "viewer";
  const [latest, tracks, codes] = await Promise.all([
    latestSessionFor(null, user.id),
    listTracks(user.id, ws.id),
    canEdit ? listCodes(user.id, ws.id) : Promise.resolve([]),
  ]);
  const now = new Date();
  const result = latest?.result ?? null;
  const images = result ? publicImages(result.moodboard.slice(0, 4)) : [];
  const base = `/w/${ws.slug}/dna`;
  return (
    <div className="mx-auto max-w-5xl px-6 py-10 md:px-10 md:py-14" data-testid="dna-hub">
      <p className="eyebrow text-muted-foreground">Taste DNA</p>
      {result && latest ? (
        <section className="mt-5 grid gap-8 md:grid-cols-[1.1fr_1fr] md:items-end">
          <div>
            <h1 className="font-serif text-[56px] leading-[0.96] md:text-[80px]" data-testid="dna-hub-name">{result.name}</h1>
            <p className="mt-4 text-[15px] text-muted-foreground">{leanLine(result.scores)}. Your personal taste, from the quiz. It is yours alone and separate from the brand profile.</p>
            <div className="mt-5 flex h-9 max-w-md overflow-hidden rounded-sm">
              {result.palette.map((c) => <span key={c.hex} className="flex-1" style={{ background: c.hex }} title={`${c.role} ${c.hex}`} />)}
            </div>
            <div className="mt-7 flex flex-wrap items-center gap-4">
              <Link href={`${base}/make`} className={buttonVariants({ variant: "accent", size: "lg" })} data-testid="dna-hub-make">Make something from it</Link>
              <Link href={`/dna/${latest.token}`} className="text-[15px] text-ink underline decoration-ink/30 underline-offset-[6px] hover:decoration-ink">Open your page</Link>
              <Link href="/quiz" className="text-[15px] text-muted-foreground underline decoration-ink/20 underline-offset-[6px] hover:text-ink">Retake the quiz</Link>
            </div>
          </div>
          <div className="grid grid-cols-4 gap-2 md:grid-cols-2">
            {images.map((i) => <img key={i.id} src={i.small} alt={i.alt} className="aspect-square w-full rounded-sm object-cover" />)}
          </div>
        </section>
      ) : (
        <section className="mt-5" data-testid="dna-hub-empty">
          <h1 className="font-serif text-[48px] leading-[1] md:text-[64px]">You have not taken the quiz yet</h1>
          <p className="mt-4 max-w-lg text-[16px] leading-relaxed text-muted-foreground">Fourteen picture comparisons, about a minute. You get a name, a palette and a moodboard for your own taste, kept as a personal profile next to the brand&apos;s.</p>
          <Link href="/quiz" className={buttonVariants({ variant: "accent", size: "lg" }) + " mt-7"}>Take the quiz</Link>
        </section>
      )}

      <nav className="mt-14 divide-y divide-border border-y border-border" aria-label="Taste DNA">
        {[
          { href: `${base}/make`, title: "Make something from your taste", text: "A home, a fashion collection, a magazine cover or a brand identity. Four drafts, 2 credits." },
          { href: `${base}/recap?month=${monthKey(now)}`, title: "This month's recap", text: "What this workspace saved, approved and made, and how the profile moved." },
          { href: `${base}/wrapped?year=${now.getUTCFullYear()}`, title: `Wrapped ${now.getUTCFullYear()}`, text: "The year in six cards." },
        ].map((l) => (
          <Link key={l.href} href={l.href} className="group grid gap-1 py-5 md:grid-cols-[1fr_1.2fr] md:items-baseline md:gap-8">
            <span className="font-serif text-[28px] leading-tight group-hover:underline group-hover:decoration-ink/30 group-hover:underline-offset-[6px]">{l.title}</span>
            <span className="text-[15px] text-muted-foreground">{l.text}</span>
          </Link>
        ))}
      </nav>

      {canEdit ? (
        <CodesPanel
          workspaceId={ws.id}
          tracks={tracks.map((t) => ({ id: t.id, name: t.name, kind: t.kind }))}
          initial={codes.map((c) => ({ ...c, expires_at: c.expires_at?.toISOString() ?? null, revoked_at: c.revoked_at?.toISOString() ?? null, created_at: c.created_at.toISOString() }))}
          suggestedLabel={ws.name}
        />
      ) : (
        <p className="mt-14 text-sm text-muted-foreground">Taste codes can be created and applied by editors and owners.</p>
      )}
    </div>
  );
}
