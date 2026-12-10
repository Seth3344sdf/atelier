"use client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Badge, ErrorState, Skeleton } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";

interface Template {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  showcase: string;
  image_count: number;
  uses: number;
  covers: string[];
  own: boolean;
}
interface TemplateDetail extends Template {
  images: { id: string; thumb_url: string; license: string; caption: string | null }[];
  notes: string[];
  swatches: string[];
}

const LICENSE_LABEL: Record<string, string> = { cc0: "CC0", owned: "Showcase", generated: "Showcase" };

/**
 * Templates come only from boards in workspaces that opted in to the showcase,
 * and show only CC0, generated and brand-owned images (enforced by RLS).
 */
export function TemplateGallery({ onUse, disabled }: { onUse: (id: string, name: string) => void; disabled: boolean }) {
  const [category, setCategory] = useState<string | null>(null);
  const linked = useSearchParams().get("template");
  const [preview, setPreview] = useState<string | null>(linked && /^[0-9a-f-]{36}$/i.test(linked) ? linked : null);
  const q = useQuery({
    queryKey: ["templates", category],
    queryFn: () => apiFetch<{ templates: Template[]; categories: string[] }>(`/api/templates${category ? `?category=${category}` : ""}`),
  });
  if (q.isLoading) return <section className="mt-12"><Skeleton className="h-48" /></section>;
  if (q.error) return <section className="mt-12"><ErrorState title="Couldn't load templates" error={q.error} onRetry={() => q.refetch()} /></section>;
  if (!q.data?.templates.length && !category) return null;

  return (
    <section className="mt-12" data-testid="template-gallery">
      <h2 className="font-serif text-xl">Start from a template</h2>
      <p className="mb-3 text-sm text-muted-foreground">
        Public-domain (CC0) references and boards from brands that chose to share them. Saved web images are never shown here.
      </p>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {[null, ...(q.data?.categories ?? [])].map((c) => (
          <button key={c ?? "all"} type="button" onClick={() => setCategory(c)}
            className={cn("rounded-full border px-3 py-1 text-xs capitalize", category === c ? "border-primary bg-primary text-primary-foreground" : "bg-white hover:bg-muted")}>
            {c ?? "All"}
          </button>
        ))}
      </div>
      {q.data?.templates.length === 0 ? (
        <p className="text-sm text-muted-foreground">No templates in this category yet.</p>
      ) : (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {q.data!.templates.map((t) => (
            <div key={t.id} className="overflow-hidden rounded-lg border bg-white" data-testid="template-card">
              <button type="button" className="grid aspect-[4/3] w-full grid-cols-2 grid-rows-2 gap-0.5 bg-muted" onClick={() => setPreview(t.id)} aria-label={`Preview ${t.name}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {[0, 1, 2, 3].map((i) => (t.covers[i] ? <img key={i} src={t.covers[i]} alt="" className="h-full w-full object-cover" /> : <div key={i} />))}
              </button>
              <div className="flex items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                  <h3 className="truncate font-medium">{t.name}</h3>
                  <p className="truncate text-xs text-muted-foreground">
                    {t.image_count} images · {t.own ? "your showcase" : t.showcase}{t.uses ? ` · used ${t.uses}×` : ""}
                  </p>
                </div>
                <Button size="sm" variant="outline" disabled={disabled} onClick={() => onUse(t.id, t.name)} data-testid="use-template">Use</Button>
              </div>
            </div>
          ))}
        </div>
      )}
      <TemplatePreview id={preview} onClose={() => setPreview(null)} onUse={onUse} disabled={disabled} />
    </section>
  );
}

function TemplatePreview({ id, onClose, onUse, disabled }: { id: string | null; onClose: () => void; onUse: (id: string, name: string) => void; disabled: boolean }) {
  const q = useQuery({ queryKey: ["template", id], queryFn: () => apiFetch<TemplateDetail>(`/api/templates/${id}`), enabled: Boolean(id) });
  const t = q.data;
  const showcaseCount = t?.images.filter((i) => i.license !== "cc0").length ?? 0;
  return (
    <Dialog open={Boolean(id)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={t?.name ?? "Template"} description={t ? `${t.showcase}${t.category ? ` · ${t.category}` : ""}` : undefined} wide>
        {q.isLoading || !t ? (
          <Skeleton className="h-64" />
        ) : (
          <div className="grid gap-4" data-testid="template-preview">
            {t.description && <p className="text-sm">{t.description}</p>}
            <div className="grid max-h-[50vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
              {t.images.map((i) => (
                <div key={i.id} className="relative overflow-hidden rounded-md border">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={i.thumb_url} alt={i.caption ?? ""} className="aspect-square w-full object-cover" />
                  <Badge className="absolute bottom-1 left-1 bg-white/90">{LICENSE_LABEL[i.license] ?? i.license}</Badge>
                </div>
              ))}
            </div>
            {(t.swatches.length > 0 || t.notes.length > 0) && (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {t.swatches.map((s) => <span key={s} className="size-6 rounded border" style={{ background: s }} title={s} />)}
                {t.notes.slice(0, 3).map((n) => <span key={n} className="rounded bg-muted px-2 py-1 text-xs">{n}</span>)}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              Using it copies the board into your workspace. CC0 images keep their licence and attribution.
              {showcaseCount > 0 && ` ${showcaseCount} image${showcaseCount === 1 ? "" : "s"} from ${t.showcase} arrive as private references — never used for training.`}
            </p>
            <div className="flex justify-end">
              <Button disabled={disabled} onClick={() => { onUse(t.id, t.name); onClose(); }} data-testid="use-template-preview">Use this template</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
