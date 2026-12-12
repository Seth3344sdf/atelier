"use client";
/** A printable page for a board's creative brief or identity sheet (the browser's print dialog saves it as a PDF). */
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Printer } from "lucide-react";
import { apiFetch } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ErrorState, Spinner } from "@/components/ui/primitives";
import { useWorkspace } from "@/components/shell/workspace-context";

interface Stamp { source?: "claude" | "local"; generated_at?: string; sample?: number }
interface Brief extends Stamp { objective: string; audience: string; idea: string; look: string; do: string[]; do_not: string[]; deliverables: string[] }
interface Identity extends Stamp {
  palette: { hex: string; role: string; name: string }[];
  type_pairing: { heading: string; body: string; why: string };
  logo_direction: string; image_rules: string[]; applications: { title: string; idea: string }[];
}
interface Data {
  board: { id: string; name: string; description: string | null; brief: Brief | null; identity: Identity | null };
  assets: { id: string; thumb_url: string; caption: string | null; license: string; storage_path: string | null }[];
}
const SHAREABLE = new Set(["owned", "generated", "cc0", "cc_by"]);

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="break-inside-avoid border-t border-border pt-4 print:border-black/20"><h2 className="eyebrow mb-1.5 text-muted-foreground print:text-black/60">{title}</h2><div className="text-[15px] leading-relaxed">{children}</div></section>;
}
const List = ({ items }: { items: string[] }) => <ul className="list-disc space-y-0.5 pl-5">{items.map((x) => <li key={x}>{x}</li>)}</ul>;

export function BoardSheet({ boardId, doc }: { boardId: string; doc: "brief" | "identity" }) {
  const ws = useWorkspace();
  const q = useQuery({ queryKey: ["board-sheet", boardId], queryFn: () => apiFetch<Data>(`/api/boards/${boardId}`) });
  if (q.isLoading) return <div className="grid h-[60vh] place-items-center"><Spinner /></div>;
  if (q.error || !q.data) return <div className="p-8"><ErrorState error={q.error} onRetry={() => void q.refetch()} /></div>;
  const { board, assets } = q.data;
  const brief = board.brief, identity = board.identity;
  const stamp: Stamp | null = doc === "brief" ? brief : identity;
  // Saved web images and hotlinked stock are private references: a page meant to be printed and passed on leaves them out.
  const pictures = assets.filter((a) => SHAREABLE.has(a.license) && a.storage_path).slice(0, 8);
  const back = `/w/${ws.slug}/boards/${board.id}`;

  return (
    <div className="mx-auto max-w-3xl px-5 py-8 print:max-w-none print:bg-white print:px-0 print:py-0 print:text-black" data-testid="board-sheet">
      {/* Print only the sheet, not the app around it. */}
      <style>{`@media print { body * { visibility: hidden; } [data-testid="board-sheet"], [data-testid="board-sheet"] * { visibility: visible; } [data-testid="board-sheet"] { position: absolute; inset: 0 auto auto 0; width: 100%; padding: 12mm; } }`}</style>
      <div className="mb-8 flex items-center justify-between print:hidden">
        <Link href={back} className="flex items-center gap-2 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" /> Back to the board</Link>
        {stamp && <Button variant="outline" onClick={() => window.print()} data-testid="sheet-print"><Printer /> Print or save as PDF</Button>}
      </div>
      <p className="eyebrow text-muted-foreground print:text-black/60">{doc === "brief" ? "Creative brief" : "Visual identity direction"}</p>
      <h1 className="mt-1 font-serif text-[44px] leading-[1.05]">{board.name}</h1>
      {!stamp ? (
        <div className="mt-10 rounded-lg border p-6 print:hidden" data-testid="sheet-empty">
          <p className="font-serif text-[24px] leading-tight">{doc === "brief" ? "No brief yet" : "No identity sheet yet"}</p>
          <p className="mt-2 text-sm text-muted-foreground">Open the board, choose Ideas, then “{doc === "brief" ? "Creative brief" : "Visual identity"}”. It appears here once it is written.</p>
          <Button asChild className="mt-4"><Link href={back}>Open the board</Link></Button>
        </div>
      ) : (
        <>
          <p className="mt-2 text-[13px] text-muted-foreground print:text-black/60" data-testid="sheet-source">
            {stamp.source === "claude" ? "Written by Claude" : "Basic version made without AI"} from {stamp.sample ?? "the"} images on the board
            {stamp.generated_at ? `, ${new Date(stamp.generated_at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}` : ""}. A draft to edit, not a decision.
          </p>
          {pictures.length > 0 && (
            <div className="mt-6 grid grid-cols-4 gap-2">
              {pictures.map((a) => <img key={a.id} src={a.thumb_url} alt={a.caption ?? ""} className="aspect-square w-full rounded object-cover" />)}
            </div>
          )}
          <div className="mt-8 grid gap-5">
            {doc === "brief" && brief && (
              <>
                <Section title="Objective">{brief.objective}</Section>
                <Section title="Audience">{brief.audience}</Section>
                <Section title="Idea">{brief.idea}</Section>
                <Section title="Look">{brief.look}</Section>
                <div className="grid gap-5 sm:grid-cols-2">
                  <Section title="Do"><List items={brief.do} /></Section>
                  <Section title="Do not"><List items={brief.do_not} /></Section>
                </div>
                <Section title="Deliverables"><List items={brief.deliverables} /></Section>
              </>
            )}
            {doc === "identity" && identity && (
              <>
                <Section title="Palette">
                  <div className="flex gap-2">
                    {identity.palette.map((p) => (
                      <div key={p.hex} className="min-w-0 flex-1">
                        <div className="h-20 rounded border border-black/10" style={{ background: p.hex, printColorAdjust: "exact", WebkitPrintColorAdjust: "exact" }} />
                        <p className="mt-1 text-[13px]">{p.name} · {p.role}</p>
                        <p className="font-mono text-[11px] uppercase text-muted-foreground print:text-black/60">{p.hex}</p>
                      </div>
                    ))}
                  </div>
                </Section>
                <Section title="Type pairing"><p>Headings: {identity.type_pairing.heading}</p><p>Body: {identity.type_pairing.body}</p><p className="text-muted-foreground print:text-black/60">{identity.type_pairing.why}</p></Section>
                <Section title="Logo direction">{identity.logo_direction}</Section>
                <Section title="Image style rules"><List items={identity.image_rules} /></Section>
                <Section title="Applications"><ul className="space-y-1">{identity.applications.map((a) => <li key={a.title}><strong className="font-medium">{a.title}.</strong> {a.idea}</li>)}</ul></Section>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
