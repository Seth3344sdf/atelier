"use client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input, Spinner } from "@/components/ui/primitives";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

interface Item { id: string; thumb_url: string; caption: string | null; source_title: string | null }

/** Pick one image from this workspace's library. */
export function AssetPicker({ open, onOpenChange, title, description, onPick }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; onPick: (assetId: string) => void | Promise<void> }) {
  const ws = useWorkspace();
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ["performance-picker", ws.id, q],
    queryFn: () => apiFetch<{ items: Item[] }>(`/api/assets?workspace_id=${ws.id}&limit=48${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}`),
    enabled: open,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} description={description} wide>
        <Input aria-label="Search your library" placeholder="Search your library" value={q} onChange={(e) => setQ(e.target.value)} data-testid="picker-search" />
        <div className="mt-4 min-h-40">
          {list.isLoading ? (
            <div className="flex justify-center py-10"><Spinner /></div>
          ) : list.error ? (
            <p role="alert" className="text-sm text-danger">Could not load your library. <button className="underline" onClick={() => list.refetch()}>Try again</button></p>
          ) : (list.data?.items.length ?? 0) === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{q ? "No images match that search." : "Your library is empty. Upload the images you advertise with first."}</p>
          ) : (
            <ul className="grid grid-cols-4 gap-2 md:grid-cols-6" data-testid="picker-grid">
              {list.data!.items.map((a) => (
                <li key={a.id}>
                  <button type="button" disabled={busy !== null} data-testid="picker-item" title={a.source_title ?? a.caption ?? "Image"}
                    onClick={async () => { setBusy(a.id); try { await onPick(a.id); } finally { setBusy(null); } }}
                    className="group relative block w-full overflow-hidden rounded-md border border-border hover:border-ink/50">
                    <img src={a.thumb_url} alt={a.source_title ?? a.caption ?? "Library image"} className="aspect-square w-full object-cover" />
                    {busy === a.id && <span className="absolute inset-0 flex items-center justify-center bg-black/50"><Spinner /></span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="mt-4 flex justify-end"><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button></div>
      </DialogContent>
    </Dialog>
  );
}
