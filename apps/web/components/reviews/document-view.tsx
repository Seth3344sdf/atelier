"use client";
/**
 * The two shareable documents: a brief for an external designer and a white-label presentation of
 * a campaign. Used on the public page and for the in-app preview. They carry the agency's name,
 * logo and accent colour and no Atelier branding. On screen they follow the app's theme; printed
 * (or saved as PDF) they switch to black on white, one section per page where it helps.
 */
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface DocSize {
  id: string;
  label: string;
  width: number;
  height: number;
  safe: { top: number; right: number; bottom: number; left: number; note: string };
}
export interface DocImage {
  key: number;
  src: string | null;
  available: boolean;
}
interface Branding {
  agency_name: string;
  accent: string | null;
}
export interface BriefDoc extends Branding {
  doc: "brief";
  brand_name: string;
  overview: string;
  overview_source: "claude" | "local";
  style_brief: string;
  avoid: string;
  rules: { level: "mandatory" | "preferred" | "prohibited"; category: string; text: string; hex: string | null }[];
  do: string[];
  dont: string[];
  palette: { hex: string; name: string; role: string }[];
  fonts: { family: string; role: string }[];
  dimensions: { label: string; rules: string[] }[];
  deliverables: DocSize[];
  campaign: { name: string; brief: string | null } | null;
  notes: string | null;
  generated_at: string;
}
export interface PresentationDoc extends Branding {
  doc: "presentation";
  client_name: string;
  title: string;
  idea: string;
  intro: string | null;
  sizes: DocSize[];
  next_steps: string[];
  generated_at: string;
}

/** Print rules: black on white, no controls, sections that do not split across pages. */
const PRINT_CSS = `
@media print {
  @page { margin: 16mm; }
  html, body { background: #fff !important; }
  .doc-root { --color-background: #fff; --color-foreground: #111; --color-ink: #111; --color-muted: #f1f1f1; --color-muted-foreground: #555; --color-border: #d9d9d9; --color-white: #fff; color: #111; background: #fff; }
  .doc-root .doc-noprint { display: none !important; }
  .doc-root section, .doc-root figure, .doc-root li { break-inside: avoid; }
  .doc-root .doc-page { break-after: page; min-height: auto !important; }
  .doc-root * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

function Shell({ children, accent, testId }: { children: React.ReactNode; accent: string | null; testId: string }) {
  return (
    <article className="doc-root mx-auto max-w-4xl px-5 py-10 md:px-10 md:py-16" data-testid={testId} style={accent ? ({ "--doc-accent": accent } as React.CSSProperties) : undefined}>
      <style dangerouslySetInnerHTML={{ __html: PRINT_CSS }} />
      {children}
    </article>
  );
}

function Masthead({ agency, logo, label }: { agency: string; logo: string | null; label: string }) {
  return (
    <header className="flex items-center justify-between gap-4 border-b border-border pb-4">
      <div className="flex min-w-0 items-center gap-3">
        {logo && <img src={logo} alt="" className="h-8 w-auto max-w-32 object-contain" onError={(e) => (e.currentTarget.style.display = "none")} />}
        <span className="truncate text-sm font-medium" data-testid="doc-agency">{agency}</span>
      </div>
      <div className="flex items-center gap-3">
        <span className="eyebrow text-muted-foreground">{label}</span>
        <Button size="sm" variant="outline" className="doc-noprint" onClick={() => window.print()} data-testid="doc-print"><Printer /> Print or save as PDF</Button>
      </div>
    </header>
  );
}

function H2({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="mb-4 flex items-baseline gap-3 font-serif text-[26px] leading-tight">
      <span aria-hidden className="inline-block h-3 w-3 shrink-0 translate-y-[-2px] rounded-full" style={{ background: "var(--doc-accent, var(--color-accent))" }} />
      {children}
    </h2>
  );
}

function SizeTable({ sizes }: { sizes: DocSize[] }) {
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm" data-testid="doc-sizes">
        <thead className="text-xs text-muted-foreground">
          <tr><th className="py-2 pr-4 font-normal">Format</th><th className="py-2 pr-4 font-normal">Pixels</th><th className="py-2 font-normal">Keep clear (top / right / bottom / left)</th></tr>
        </thead>
        <tbody>
          {sizes.map((s) => (
            <tr key={s.id} className="border-t border-border align-top">
              <td className="py-2 pr-4">{s.label}</td>
              <td className="py-2 pr-4 font-mono text-[13px]">{s.width} × {s.height}</td>
              <td className="py-2 text-muted-foreground"><span className="font-mono text-[13px] text-foreground">{pct(s.safe.top)} / {pct(s.safe.right)} / {pct(s.safe.bottom)} / {pct(s.safe.left)}</span><span className="block text-xs">{s.safe.note}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Gallery({ images, columns = 3 }: { images: DocImage[]; columns?: 2 | 3 }) {
  const shown = images.filter((i) => i.available && i.src);
  if (shown.length === 0) return <p className="text-sm text-muted-foreground">No images to show.</p>;
  return (
    <ul className={columns === 2 ? "grid grid-cols-1 gap-3 sm:grid-cols-2" : "grid grid-cols-2 gap-3 md:grid-cols-3"} data-testid="doc-images">
      {shown.map((i) => (
        <li key={i.key}>
          <img src={i.src!} alt={`Image ${i.key + 1}`} loading="lazy" className="w-full rounded-md object-cover" />
        </li>
      ))}
    </ul>
  );
}

const LEVEL_LABEL = { mandatory: "Mandatory", preferred: "Preferred", prohibited: "Prohibited" } as const;

export function BriefDocument({ doc, images, logo }: { doc: BriefDoc; images: DocImage[]; logo: string | null }) {
  const levels = (["mandatory", "preferred", "prohibited"] as const).map((l) => ({ level: l, rules: doc.rules.filter((r) => r.level === l) })).filter((g) => g.rules.length);
  return (
    <Shell accent={doc.accent} testId="brief-document">
      <Masthead agency={doc.agency_name} logo={logo} label="Creative brief" />
      <section className="py-10">
        <p className="eyebrow text-muted-foreground">Brief for a designer</p>
        <h1 className="mt-3 font-serif text-[44px] leading-[1.05] md:text-[60px]">{doc.campaign?.name ?? doc.brand_name}</h1>
        {doc.campaign && <p className="mt-2 text-sm text-muted-foreground">{doc.brand_name}</p>}
        <p className="mt-6 max-w-2xl text-[17px] leading-relaxed" data-testid="brief-overview">{doc.overview}</p>
        {doc.overview_source === "local" && <p className="mt-2 text-xs text-muted-foreground">Overview assembled from the brand profile (basic version).</p>}
      </section>

      {doc.campaign?.brief && <section className="mb-10"><H2>The job</H2><p className="max-w-2xl whitespace-pre-wrap text-sm leading-relaxed">{doc.campaign.brief}</p></section>}
      {doc.notes && <section className="mb-10"><H2>Notes from the team</H2><p className="max-w-2xl whitespace-pre-wrap text-sm leading-relaxed">{doc.notes}</p></section>}

      {doc.style_brief && <section className="mb-10"><H2>How the brand looks</H2><p className="max-w-2xl whitespace-pre-wrap text-sm leading-relaxed">{doc.style_brief}</p></section>}

      {doc.dimensions.length > 0 && (
        <section className="mb-10">
          <H2>Taste rules</H2>
          <div className="grid gap-6 sm:grid-cols-2">
            {doc.dimensions.map((d) => (
              <div key={d.label}>
                <h3 className="eyebrow mb-2 text-muted-foreground">{d.label}</h3>
                <ul className="grid gap-1.5 text-sm">{d.rules.map((r) => <li key={r}>{r}</li>)}</ul>
              </div>
            ))}
          </div>
        </section>
      )}

      {levels.length > 0 && (
        <section className="mb-10" data-testid="brief-rules">
          <H2>Brand rules</H2>
          <div className="grid gap-6 sm:grid-cols-3">
            {levels.map((g) => (
              <div key={g.level}>
                <h3 className="eyebrow mb-2 text-muted-foreground">{LEVEL_LABEL[g.level]}</h3>
                <ul className="grid gap-1.5 text-sm">
                  {g.rules.map((r, i) => (
                    <li key={i} className="flex items-start gap-2">{r.hex && <span className="mt-1 size-3 shrink-0 rounded-full border border-border" style={{ background: r.hex }} />}<span>{r.text}</span></li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}

      {(doc.do.length > 0 || doc.dont.length > 0 || doc.avoid) && (
        <section className="mb-10">
          <H2>Do and do not</H2>
          <div className="grid gap-6 sm:grid-cols-2">
            <div><h3 className="eyebrow mb-2 text-muted-foreground">Do</h3>{doc.do.length ? <ul className="grid gap-1.5 text-sm">{doc.do.map((d) => <li key={d}>{d}</li>)}</ul> : <p className="text-sm text-muted-foreground">Nothing listed.</p>}</div>
            <div><h3 className="eyebrow mb-2 text-muted-foreground">Do not</h3>
              {doc.dont.length > 0 && <ul className="grid gap-1.5 text-sm">{doc.dont.map((d) => <li key={d}>{d}</li>)}</ul>}
              {doc.avoid && <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{doc.avoid}</p>}
            </div>
          </div>
        </section>
      )}

      {doc.palette.length > 0 && (
        <section className="mb-10">
          <H2>Palette</H2>
          <ul className="flex flex-wrap gap-3" data-testid="brief-palette">
            {doc.palette.map((c) => (
              <li key={c.hex} className="w-24">
                <span className="block h-16 rounded-md border border-border" style={{ background: c.hex }} />
                <span className="mt-1.5 block font-mono text-[12px]">{c.hex.toUpperCase()}</span>
                <span className="block text-xs text-muted-foreground">{c.name || c.role}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {doc.fonts.length > 0 && (
        <section className="mb-10">
          <H2>Type</H2>
          <ul className="grid gap-2 text-sm">{doc.fonts.map((f) => <li key={f.family + f.role}><span className="text-[17px]">{f.family}</span>{f.role && <span className="ml-2 text-muted-foreground">{f.role}</span>}</li>)}</ul>
        </section>
      )}

      <section className="mb-10">
        <H2>References</H2>
        <p className="mb-4 max-w-2xl text-sm text-muted-foreground">Images the brand owns or made. Use them for direction, not for reuse.</p>
        <Gallery images={images} />
      </section>

      <section className="mb-10"><H2>Deliverables and sizes</H2><SizeTable sizes={doc.deliverables} /></section>

      <footer className="border-t border-border pt-4 text-xs text-muted-foreground">Prepared by {doc.agency_name} on {new Date(doc.generated_at).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}. Confidential: for the recipient only.</footer>
    </Shell>
  );
}

export function PresentationDocument({ doc, images, logo }: { doc: PresentationDoc; images: DocImage[]; logo: string | null }) {
  const cover = images.find((i) => i.available && i.src);
  return (
    <Shell accent={doc.accent} testId="presentation-document">
      <Masthead agency={doc.agency_name} logo={logo} label="Presentation" />
      <section className="doc-page flex min-h-[70vh] flex-col justify-center py-12">
        <p className="eyebrow" style={{ color: "var(--doc-accent, var(--color-accent))" }}>{doc.client_name}</p>
        <h1 className="mt-4 font-serif text-[52px] leading-[1.02] md:text-[84px]" data-testid="presentation-title">{doc.title}</h1>
        <p className="mt-4 text-sm text-muted-foreground">Presented by {doc.agency_name}</p>
        {cover && <img src={cover.src!} alt="" className="mt-10 max-h-[46vh] w-full rounded-md object-cover" />}
      </section>

      <section className="doc-page py-10">
        <H2>The idea</H2>
        {doc.intro && <p className="mb-4 max-w-2xl text-[19px] leading-relaxed">{doc.intro}</p>}
        <p className="max-w-2xl whitespace-pre-wrap text-[15px] leading-relaxed text-muted-foreground">{doc.idea || "No written idea was attached to this campaign."}</p>
      </section>

      <section className="py-10"><H2>The images</H2><Gallery images={images} columns={2} /></section>

      {doc.sizes.length > 0 && <section className="py-10"><H2>Sizes</H2><SizeTable sizes={doc.sizes} /></section>}

      <section className="py-10">
        <H2>Next steps</H2>
        <ol className="grid gap-3 text-[15px]">
          {doc.next_steps.map((s, i) => <li key={i} className="flex gap-3"><span className="font-mono text-[13px] text-muted-foreground">{String(i + 1).padStart(2, "0")}</span>{s}</li>)}
        </ol>
      </section>

      <footer className="border-t border-border pt-4 text-xs text-muted-foreground">{doc.agency_name} · {new Date(doc.generated_at).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}</footer>
    </Shell>
  );
}
