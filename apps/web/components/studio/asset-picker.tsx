"use client";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Check, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState, ErrorState, Input, Select, Skeleton } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

export interface PickedAsset { id: string; thumb_url: string; url: string; width: number | null; height: number | null; caption: string | null }

/** Pick one (source) or several (references) images from the library. */
export function AssetPicker({ open, onOpenChange, multiple, max = 14, initial = [], onPick, title }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  multiple?: boolean;
  max?: number;
  initial?: PickedAsset[];
  onPick: (a: PickedAsset[]) => void;
  title: string;
}) {
  const ws = useWorkspace();
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [origin, setOrigin] = useState("");
  const [picked, setPicked] = useState<PickedAsset[]>(initial);
  useEffect(() => { if (open) setPicked(initial); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 300); return () => clearTimeout(t); }, [q]);
  const list = useInfiniteQuery({
    queryKey: ["picker", ws.id, debounced, origin],
    enabled: open,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ workspace_id: ws.id, limit: "40" });
      if (debounced) p.set("q", debounced);
      if (origin === "owned") p.set("brand_owned", "true");
      else if (origin) p.set("origin", origin);
      if (pageParam) p.set("cursor", pageParam);
      return apiFetch<{ items: PickedAsset[]; nextCursor: string | null }>(`/api/assets?${p}`);
    },
    getNextPageParam: (l) => l.nextCursor,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  function toggle(a: PickedAsset) {
    if (!multiple) { onPick([a]); onOpenChange(false); return; }
    setPicked((cur) => (cur.some((x) => x.id === a.id) ? cur.filter((x) => x.id !== a.id) : cur.length >= max ? cur : [...cur, a]));
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent title={title} description={multiple ? `Choose up to ${max}. References are sent as temporary inputs only — never used for training.` : undefined} wide>
          <div className="mb-3 flex gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <Input className="pl-8" placeholder="Search your library…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search library" />
            </div>
            <Select value={origin} onChange={(e) => setOrigin(e.target.value)} aria-label="Filter">
              <option value="">Everything</option>
              <option value="owned">Brand-owned</option>
              <option value="generated">Generated</option>
              <option value="upload">Uploads</option>
              <option value="extension">Saved from the web</option>
            </Select>
          </div>
          {list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : list.isLoading ? (
            <div className="grid grid-cols-4 gap-2 md:grid-cols-6">{Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="aspect-square" />)}</div>
          ) : items.length === 0 ? (
            <EmptyState title="No images found" description="Upload or save images to your library first." />
          ) : (
            <div className="grid max-h-[55vh] grid-cols-4 gap-2 overflow-y-auto md:grid-cols-6" data-testid="picker-grid">
              {items.map((a) => {
                const on = picked.some((x) => x.id === a.id);
                return (
                  <button key={a.id} type="button" onClick={() => toggle(a)} className={cn("relative overflow-hidden rounded-md border", on && "ring-2 ring-accent")} data-testid="picker-item">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={a.thumb_url} alt={a.caption ?? ""} className="aspect-square w-full object-cover" loading="lazy" />
                    {on && <span className="absolute right-1 top-1 rounded-full bg-accent p-0.5 text-white"><Check className="size-3" /></span>}
                  </button>
                );
              })}
              {list.hasNextPage && <Button variant="outline" className="col-span-full" onClick={() => list.fetchNextPage()} loading={list.isFetchingNextPage}>Load more</Button>}
            </div>
          )}
          {multiple && (
            <div className="mt-4 flex items-center justify-between">
              <span className="text-sm text-muted-foreground">{picked.length}/{max} selected</span>
              <Button onClick={() => { onPick(picked); onOpenChange(false); }} data-testid="picker-done">Use {picked.length} image{picked.length === 1 ? "" : "s"}</Button>
            </div>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}
