"use client";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/utils";

interface Template {
  id: string;
  name: string;
  description: string | null;
  cover_urls: string[];
  item_count: number;
}

/** Templates come only from CC0 assets or brands that opted into the showcase. */
export function TemplateGallery({ onUse, disabled }: { onUse: (id: string, name: string) => void; disabled: boolean }) {
  const q = useQuery({ queryKey: ["templates"], queryFn: () => apiFetch<{ templates: Template[] }>("/api/templates") });
  if (!q.data?.templates.length) return null;
  return (
    <section className="mt-12">
      <h2 className="font-serif text-xl">Start from a template</h2>
      <p className="mb-4 text-sm text-muted-foreground">Public-domain references and boards from brands that opted into our showcase.</p>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {q.data.templates.map((t) => (
          <div key={t.id} className="overflow-hidden rounded-lg border bg-white" data-testid="template-card">
            <div className="grid aspect-[4/3] grid-cols-2 grid-rows-2 gap-0.5 bg-muted">
              {[0, 1, 2, 3].map((i) => (t.cover_urls[i] ? <img key={i} src={t.cover_urls[i]} alt="" className="h-full w-full object-cover" /> : <div key={i} />))}
            </div>
            <div className="flex items-center justify-between gap-2 p-3">
              <div>
                <h3 className="font-medium">{t.name}</h3>
                <p className="text-xs text-muted-foreground">{t.item_count} references</p>
              </div>
              <Button size="sm" variant="outline" disabled={disabled} onClick={() => onUse(t.id, t.name)}>Use</Button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
