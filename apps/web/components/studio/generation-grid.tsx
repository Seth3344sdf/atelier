"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Heart, ThumbsDown, ThumbsUp, AlertTriangle } from "lucide-react";
import { TASTE_RULES } from "@atelier/shared";
import { Badge, ErrorState, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";

export interface GenOutput {
  id: string;
  url: string;
  thumb_url: string;
  width: number | null;
  height: number | null;
  palette: { hex: string; proportion: number }[] | null;
  tags: string[];
  caption: string | null;
  brand_match: number | null;
  flagged: boolean;
  rating: string | null;
  /** Claude's review (taste harness): one-line note, defects, and whether it was regenerated. */
  review?: { note: string; defects: string[]; refined: boolean } | null;
}

export interface Generation {
  id: string;
  workspace_id: string;
  status: "queued" | "running" | "done" | "failed";
  error: string | null;
  mode: string;
  prompt: string;
  final_prompt: string;
  negative_prompt: string | null;
  size_preset: string | null;
  width: number;
  height: number;
  num_outputs: number;
  credits_used: number;
  created_at: string;
  outputs: GenOutput[];
}

export function useGeneration(id: string | null) {
  return useQuery({
    queryKey: ["generation", id],
    queryFn: () => apiFetch<Generation>(`/api/generations/${id}`),
    enabled: Boolean(id),
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "done" || q.state.data.status === "failed") ? false : 1500),
  });
}

export function BrandMatchBadge({ score, flagged, review }: { score: number | null; flagged?: boolean; review?: GenOutput["review"] }) {
  if (score == null) return null;
  const low = flagged ?? score < TASTE_RULES.brandMatchThreshold;
  const why = review
    ? `Claude's review: ${review.note}${review.defects.length ? ` (${review.defects.map((d) => d.replace(/_/g, " ")).join(", ")})` : ""}${review.refined ? " · regenerated once to fix the first attempt" : ""}`
    : low ? "Below your brand-match threshold — check before using" : "Brand match";
  return (
    <Badge tone={low ? "warning" : "success"} className="bg-white/95 shadow-sm" data-testid="brand-match" title={why}>
      {low && <AlertTriangle className="mr-1 size-3" />}
      {Math.round(score * 100)}% brand
    </Badge>
  );
}

/** Rate a generated image: feeds taste_feedback (and the next taste rebuild). */
export function RateButtons({ workspaceId, generationId, assetId, rating, onRated }: { workspaceId: string; generationId?: string; assetId: string; rating: string | null; onRated?: () => void }) {
  async function rate(r: "approved" | "rejected" | "favorite") {
    try {
      await apiFetch("/api/feedback", { method: "POST", body: JSON.stringify({ workspace_id: workspaceId, generation_id: generationId, asset_id: assetId, rating: r }) });
      toast.success(r === "rejected" ? "Got it — we'll steer away from this" : r === "favorite" ? "Added to favourites" : "Approved — your taste profile learns from this");
      onRated?.();
    } catch (e) {
      toast.error(e);
    }
  }
  const btn = (r: "approved" | "rejected" | "favorite", Icon: typeof ThumbsUp, label: string) => (
    <button type="button" onClick={() => rate(r)} aria-label={label} aria-pressed={rating === r} data-testid={`rate-${r}`}
      className={cn("rounded-full bg-white/90 p-1.5 shadow hover:bg-white", rating === r && "bg-primary text-primary-foreground hover:bg-primary")}>
      <Icon className="size-4" />
    </button>
  );
  return (
    <div className="flex gap-1">
      {btn("approved", ThumbsUp, "Approve")}
      {btn("rejected", ThumbsDown, "Reject")}
      {btn("favorite", Heart, "Favourite")}
    </div>
  );
}

/** Live grid of one generation's outputs, with skeletons while it runs. */
export function GenerationGrid({ generationId, columns = 4, selectable, selected, onToggle, onOpen }: {
  generationId: string;
  columns?: 2 | 3 | 4;
  selectable?: boolean;
  selected?: Set<string>;
  onToggle?: (assetId: string) => void;
  onOpen?: (o: GenOutput) => void;
}) {
  const qc = useQueryClient();
  const { data: g, error, refetch } = useGeneration(generationId);
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  const n = g?.num_outputs ?? 4;
  const ratio = g ? g.width / g.height : 4 / 5;
  const cols = { 2: "grid-cols-2", 3: "grid-cols-2 md:grid-cols-3", 4: "grid-cols-2 md:grid-cols-4" }[columns];
  if (g?.status === "failed") return <ErrorState title="Generation failed — your credits were refunded" error={g.error ?? undefined} />;
  return (
    <div className={cn("grid gap-3", cols)} data-testid="generation-grid" data-status={g?.status ?? "loading"}>
      {g?.status === "done"
        ? g.outputs.map((o) => (
            <figure key={o.id} className={cn("group relative overflow-hidden rounded-lg border bg-white", selected?.has(o.id) && "ring-2 ring-accent")} data-testid="gen-output">
              <button type="button" className="block w-full" onClick={() => (selectable ? onToggle?.(o.id) : onOpen?.(o))} aria-label={selectable ? "Select image" : "Open image"}>
                <img src={o.thumb_url} alt={o.caption ?? "Generated image"} className="w-full" style={{ aspectRatio: `${o.width ?? g.width}/${o.height ?? g.height}` }} />
              </button>
              <figcaption className="absolute inset-x-0 top-0 flex items-start justify-between p-2">
                <BrandMatchBadge score={o.brand_match} flagged={o.flagged} review={o.review} />
                {selectable && <input type="checkbox" checked={selected?.has(o.id) ?? false} onChange={() => onToggle?.(o.id)} aria-label="Pick" className="size-4" />}
              </figcaption>
              <div className="absolute inset-x-0 bottom-0 flex justify-end p-2 opacity-100 transition md:opacity-0 md:group-hover:opacity-100">
                <RateButtons workspaceId={g.workspace_id} generationId={g.id} assetId={o.id} rating={o.rating}
                  onRated={() => void qc.invalidateQueries({ queryKey: ["generation", generationId] })} />
              </div>
            </figure>
          ))
        : Array.from({ length: n }, (_, i) => (
            <div key={i} className="relative" style={{ aspectRatio: `${ratio}` }}>
              <Skeleton className="absolute inset-0" />
              <span className="absolute inset-x-0 bottom-2 text-center text-xs text-muted-foreground">{g?.status === "running" ? "Generating…" : "Queued…"}</span>
            </div>
          ))}
    </div>
  );
}
