import { PHOTOS } from "@/lib/marketing-photos";

export const metadata = { title: "Photo credits" };

export default function CreditsPage() {
  return (
    <main className="mx-auto max-w-4xl px-6 py-16">
      <p className="eyebrow text-muted-foreground">Photo credits</p>
      <h1 className="mt-4 font-serif text-[48px] leading-[1.02]">The photographs on these pages</h1>
      <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-muted-foreground">
        Every photograph on Atelier’s public pages is dedicated to the public domain under CC0 1.0. We found them through Openverse; they are hosted by StockSnap. CC0 asks for no credit, but the people who made them deserve it.
      </p>
      <ul className="mt-12 grid gap-x-8 gap-y-10 sm:grid-cols-2 md:grid-cols-3">
        {PHOTOS.map((p) => (
          <li key={p.slug}>
            <img src={p.src} alt={p.title} loading="lazy" className="aspect-[4/3] w-full rounded-sm object-cover" />
            <p className="mt-3 text-sm font-medium">{p.title}</p>
            <p className="text-sm text-muted-foreground">by {p.creator} · CC0 1.0</p>
            <a href={p.page} rel="noopener noreferrer" target="_blank" className="mt-1 inline-block text-sm underline decoration-ink/25 underline-offset-4 hover:decoration-ink">Source</a>
          </li>
        ))}
      </ul>
    </main>
  );
}
