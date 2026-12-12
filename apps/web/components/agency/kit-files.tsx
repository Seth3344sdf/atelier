"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRef, useState } from "react";
import { FileText, Sparkles, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, ErrorState, Skeleton, Textarea } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";

type Kind = "alt_logo" | "transparent_product" | "packaging" | "approved_example" | "rejected_example" | "guideline";
interface Item { id: string; kind: Kind; asset_id: string | null; file_name: string | null; thumb_url: string | null; text_chars: number | null; text_preview: string | null; created_at: string }

const GROUPS: { kind: Exclude<Kind, "guideline">; label: string; hint: string }[] = [
  { kind: "alt_logo", label: "Alternative logos", hint: "Reversed, one-colour and stacked versions." },
  { kind: "transparent_product", label: "Transparent product files", hint: "PNG or WebP cut-outs with a transparent background." },
  { kind: "packaging", label: "Packaging", hint: "Boxes, labels and bags as they are printed." },
  { kind: "approved_example", label: "Approved examples", hint: "Work that got signed off. Feeds the taste profile as past work." },
  { kind: "rejected_example", label: "Rejected examples", hint: "Work that was turned down. Kept as never-examples: generation steers away from them." },
];

/** Extra brand kit material beyond the main logo, colours and fonts. All of it is the brand's own upload. */
export function KitFiles() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const key = ["kit-items", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<{ items: Item[] }>(`/api/agency/kit-items?workspace_id=${ws.id}`) });
  const products = useQuery({ queryKey: ["product-shots", ws.id], queryFn: () => apiFetch<{ products: { count: number; items: { id: string; thumb_url: string }[] } }>(`/api/agency/product-shots?workspace_id=${ws.id}`) });
  const [busy, setBusy] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const refresh = () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ["brand-kit", ws.id] }); void qc.invalidateQueries({ queryKey: ["product-shots", ws.id] }); };

  async function upload(kind: Kind, files: FileList | null, text?: string) {
    if (!files?.length && !text) return;
    setBusy(kind);
    try {
      const fd = new FormData();
      fd.set("workspace_id", ws.id);
      fd.set("kind", kind);
      if (kind === "guideline") {
        if (files?.[0]) fd.set("file", files[0]);
        else fd.set("text", text ?? "");
      } else for (const f of Array.from(files ?? [])) fd.append("files", f);
      const r = await apiFetch<{ added: { warning?: string; chars?: number }[]; failed: { name: string; error: string }[] }>("/api/agency/kit-items", { method: "POST", body: fd });
      for (const a of r.added) if (a.warning) toast.info(a.warning);
      if (r.failed.length) toast.error(`${r.failed.length} file${r.failed.length === 1 ? "" : "s"} could not be added: ${r.failed[0]!.error}`);
      else toast.success(kind === "guideline" ? `Guideline added (${r.added[0]?.chars ?? 0} characters read)` : `Added ${r.added.length} file${r.added.length === 1 ? "" : "s"}`);
      setPasted("");
      refresh();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
      for (const el of Object.values(inputs.current)) if (el) el.value = "";
    }
  }
  async function remove(item: Item) {
    try {
      await apiFetch(`/api/agency/kit-items?workspace_id=${ws.id}&id=${item.id}`, { method: "DELETE" });
      refresh();
    } catch (e) {
      toast.error(e);
    }
  }
  async function rulesFrom(item: Item) {
    setBusy(item.id);
    try {
      const r = await apiFetch<{ added: number; source: "claude" | "local" }>("/api/agency/rules/suggest", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, item_id: item.id }) });
      toast.success(`${r.added} suggested rule${r.added === 1 ? "" : "s"} added${r.source === "local" ? " (basic reading: sentences that look like rules)" : " (read by Claude)"}. Confirm them under Brand rules.`);
      void qc.invalidateQueries({ queryKey: ["brand-rules", ws.id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }

  const items = q.data?.items ?? [];
  const guidelines = items.filter((i) => i.kind === "guideline");
  return (
    <Card className="grid gap-6 p-6" data-testid="kit-files">
      <div>
        <h2 className="font-serif text-[26px] leading-tight">More brand material</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Your own files only. Everything here stays private to this workspace.</p>
      </div>

      <section aria-label="Products" data-testid="products-summary">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Products <span className="font-normal text-muted-foreground" data-testid="products-count">{products.data ? `${products.data.products.count} image${products.data.products.count === 1 ? "" : "s"}` : ""}</span></h3>
          <Link href={`/w/${ws.slug}/library?upload=product`} className="text-sm underline underline-offset-4">Upload product photos</Link>
        </div>
        {products.isLoading ? <Skeleton className="mt-2 h-16" /> : products.error ? <p className="mt-2 text-sm text-danger" role="alert">Could not load products. <button className="underline" onClick={() => products.refetch()}>Try again</button></p> : products.data!.products.count === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">No product images yet. Product shots and the taste profile both use them.</p>
        ) : (
          <ul className="mt-2 grid grid-cols-6 gap-1.5 sm:grid-cols-10" data-testid="products-grid">
            {products.data!.products.items.slice(0, 20).map((p) => <li key={p.id}><img src={p.thumb_url} alt="Product" className="aspect-square w-full rounded-sm object-cover" /></li>)}
          </ul>
        )}
      </section>

      {q.isLoading ? <Skeleton className="h-40" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <>
          {GROUPS.map((g) => {
            const mine = items.filter((i) => i.kind === g.kind);
            return (
              <section key={g.kind} aria-label={g.label} data-testid={`kit-${g.kind}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div><h3 className="text-sm font-medium">{g.label} <span className="font-normal text-muted-foreground">{mine.length || ""}</span></h3><p className="text-xs text-muted-foreground">{g.hint}</p></div>
                  {editor && (
                    <>
                      <input ref={(el) => { inputs.current[g.kind] = el; }} type="file" multiple accept="image/png,image/jpeg,image/webp" className="sr-only" id={`kit-file-${g.kind}`} data-testid={`kit-input-${g.kind}`} onChange={(e) => upload(g.kind, e.target.files)} />
                      <Button size="sm" variant="outline" loading={busy === g.kind} onClick={() => inputs.current[g.kind]?.click()}><Upload /> Add</Button>
                    </>
                  )}
                </div>
                {mine.length > 0 && (
                  <ul className="mt-2 grid grid-cols-4 gap-2 sm:grid-cols-8">
                    {mine.map((i) => (
                      <li key={i.id} className="group relative" data-testid="kit-item">
                        {i.thumb_url ? <img src={i.thumb_url} alt={i.file_name ?? g.label} className="aspect-square w-full rounded-md border border-border bg-muted object-contain" /> : <span className="block aspect-square rounded-md bg-muted" />}
                        {editor && <button type="button" aria-label={`Remove ${i.file_name ?? "file"}`} onClick={() => remove(i)} className="absolute right-1 top-1 rounded-full bg-black/70 p-1 text-paper opacity-0 focus-visible:opacity-100 group-hover:opacity-100"><Trash2 className="size-3" /></button>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}

          <section aria-label="Guideline documents" data-testid="kit-guideline">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div><h3 className="text-sm font-medium">Guideline documents <span className="font-normal text-muted-foreground">{guidelines.length || ""}</span></h3>
                <p className="max-w-2xl text-xs text-muted-foreground">A PDF, .txt or .md of your brand guidelines. Atelier reads the text and can suggest rules from it; nothing in a document becomes a rule until you confirm it. Scanned PDFs can&apos;t be read: paste the text instead.</p></div>
              {editor && (
                <>
                  <input ref={(el) => { inputs.current.guideline = el; }} type="file" accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown" className="sr-only" data-testid="kit-input-guideline" onChange={(e) => upload("guideline", e.target.files)} />
                  <Button size="sm" variant="outline" loading={busy === "guideline"} onClick={() => inputs.current.guideline?.click()}><Upload /> Add a document</Button>
                </>
              )}
            </div>
            {editor && (
              <div className="mt-3 grid gap-2">
                <Textarea aria-label="Paste guideline text" value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="Or paste guideline text here" className="min-h-16" data-testid="guideline-paste" />
                <div><Button size="sm" variant="outline" disabled={pasted.trim().length < 20} loading={busy === "guideline"} onClick={() => upload("guideline", null, pasted)} data-testid="guideline-paste-add">Add pasted text</Button></div>
              </div>
            )}
            {guidelines.length > 0 && (
              <ul className="mt-3 grid gap-2">
                {guidelines.map((g) => (
                  <li key={g.id} className="rounded-md border border-border p-3 text-sm" data-testid="guideline-item">
                    <div className="flex flex-wrap items-center gap-2">
                      <FileText className="size-4 text-muted-foreground" strokeWidth={1.5} />
                      <span className="min-w-0 flex-1 truncate font-medium">{g.file_name}</span>
                      <Badge>{(g.text_chars ?? 0).toLocaleString()} characters read</Badge>
                      {editor && <Button size="sm" variant="outline" loading={busy === g.id} onClick={() => rulesFrom(g)} data-testid="guideline-suggest"><Sparkles /> Suggest rules</Button>}
                      {editor && <Button size="icon" variant="ghost" aria-label={`Remove ${g.file_name}`} onClick={() => remove(g)}><Trash2 /></Button>}
                    </div>
                    {g.text_preview && <p className="mt-2 line-clamp-2 text-xs text-muted-foreground">{g.text_preview}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </Card>
  );
}
