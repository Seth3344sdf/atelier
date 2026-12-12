"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Camera } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Label, Skeleton, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { GenerationGrid } from "@/components/studio/generation-grid";

interface Data {
  products: { count: number; items: { id: string; thumb_url: string; title: string | null }[] };
  shoots: { id: string; product_asset_id: string; scenes: string[]; generation_ids: string[]; created_at: string }[];
  scenes: { id: string; label: string }[];
  drafts: number;
  credits: number;
  pixel_protection: boolean;
}
const SCENE_HINT: Record<string, string> = { studio: "Seamless backdrop, soft light", lifestyle: "In use, in a real setting", flat_lay: "From above, with quiet props", seasonal: "A still life for the season" };

/** "Product shots": pick one product image and scenes; four drafts use the product as the reference. */
export function ProductShotsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["product-shots", ws.id], queryFn: () => apiFetch<Data>(`/api/agency/product-shots?workspace_id=${ws.id}`), enabled: open });
  const [product, setProduct] = useState<string | null>(null);
  const [scenes, setScenes] = useState<string[]>(["studio"]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<string[] | null>(null);
  useEffect(() => {
    if (open) {
      setRunning(null);
      setError(null);
    }
  }, [open]);

  async function start() {
    if (!product) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ generation_ids: string[] }>("/api/agency/product-shots", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, product_asset_id: product, scenes, note: note.trim() || undefined }) });
      setRunning(r.generation_ids);
      void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
      void qc.invalidateQueries({ queryKey: ["product-shots", ws.id] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start the shoot");
    } finally {
      setBusy(false);
    }
  }
  const d = q.data;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent title="Product shots" wide description="New photography from a product image you already have. The product image is the reference for every draft.">
          {q.isLoading ? <Skeleton className="h-64" /> : q.error || !d ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : running ? (
            <div data-testid="product-shots-running">
              <p className="mb-4 text-sm text-muted-foreground">{d.drafts} drafts are being made. They are saved to your library; rate them to teach your taste profile.{!d.pixel_protection && " The product is kept by reference and prompt, which is close but not pixel-exact: check labels and logos before you publish."}</p>
              <div className="grid gap-4">{running.map((id) => <GenerationGrid key={id} generationId={id} columns={4} />)}</div>
              <div className="mt-4 flex justify-end gap-2"><Button variant="outline" onClick={() => setRunning(null)}>Make more</Button><Button onClick={() => onOpenChange(false)}>Done</Button></div>
            </div>
          ) : d.products.count === 0 ? (
            <EmptyState icon={<Camera />} title="No product images yet" description="Upload your product photos in the Library and choose “Product” as the kind. They stay private to your workspace."
              action={<Button asChild><Link href={`/w/${ws.slug}/library?upload=product`}>Upload product photos</Link></Button>} />
          ) : (
            <div className="grid gap-5">
              <div>
                <p className="mb-2 text-sm font-medium">Product <span className="font-normal text-muted-foreground">({d.products.count} in your library)</span></p>
                <ul className="grid max-h-56 grid-cols-4 gap-2 overflow-y-auto pr-1 sm:grid-cols-6" data-testid="product-picker">
                  {d.products.items.map((p) => (
                    <li key={p.id}>
                      <button type="button" aria-pressed={product === p.id} onClick={() => setProduct(p.id)} title={p.title ?? "Product"} data-testid="product-item"
                        className={cn("block w-full overflow-hidden rounded-md border-2", product === p.id ? "border-ink" : "border-transparent")}>
                        <img src={p.thumb_url} alt={p.title ?? "Product image"} className="aspect-square w-full object-cover" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
              <fieldset>
                <legend className="mb-2 text-sm font-medium">Scenes <span className="font-normal text-muted-foreground">({d.drafts} drafts in total, shared between the scenes you choose)</span></legend>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {d.scenes.map((s) => {
                    const on = scenes.includes(s.id);
                    return (
                      <button key={s.id} type="button" aria-pressed={on} data-testid={`scene-${s.id}`}
                        onClick={() => setScenes((cur) => (on ? (cur.length > 1 ? cur.filter((x) => x !== s.id) : cur) : [...cur, s.id]))}
                        className={cn("rounded-md border p-3 text-left text-sm transition-colors", on ? "border-ink bg-ink/[0.05]" : "border-border text-muted-foreground hover:border-ink/30")}>
                        <span className="block font-medium text-foreground">{s.label}</span><span className="text-xs">{SCENE_HINT[s.id]}</span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
              <div className="grid gap-1.5"><Label htmlFor="ps-note">Art direction <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id="ps-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={400} className="min-h-16" placeholder="Warm stone surface, morning light" /></div>
              {error && <p role="alert" className="text-sm text-danger" data-testid="product-shots-error">{error}</p>}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">Uses your brand taste. {d.drafts} drafts cost {d.credits} credits.</p>
                <Button onClick={start} loading={busy} disabled={!product} data-testid="product-shots-start"><Camera /> Make {d.drafts} drafts · {d.credits} credits</Button>
              </div>
            </div>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}
