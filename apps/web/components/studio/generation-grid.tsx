"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Crosshair, Heart, ThumbsDown, ThumbsUp, AlertTriangle, ChevronDown } from "lucide-react";
import { defectLabel } from "@/lib/editor/defects";
import { TASTE_RULES } from "@atelier/shared";
import { Badge, ErrorState, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { RegionMarker } from "@/components/taste/region-marker";
import { PredictedPickMark } from "@/components/taste/predicted-pick";
import type { DraftPrediction } from "@/lib/taste/predict";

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
  /** 1 = closest to the taste among this generation's drafts. */
  rank?: number | null;
  rank_reason?: string | null;
  /** Defects found by the review or by the local checks. */
  defects?: string[];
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
  /** Drafts replaced by the review's retry. */
  alternates?: Pick<GenOutput, "id" | "url" | "thumb_url" | "width" | "height" | "caption">[];
  model?: string | null;
  route?: { reason: string; warnings: string[] } | null;
  creativity?: number | null;
  editor?: { root_asset_id: string; parent_asset_id: string; label: string; candidates: number | null } | null;
}

/** Drafts in taste order (best first); unranked drafts keep their place after the ranked ones. */
export function byRank<T extends { rank?: number | null }>(outputs: T[]): T[] {
  return [...outputs].sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99));
}

/** One small badge per detected defect (D23). Renders nothing when the image is clean. */
export function DefectBadges({ defects, className }: { defects?: string[]; className?: string }) {
  if (!defects?.length) return null;
  return (
    <span className={cn("flex flex-wrap gap-1", className)} data-testid="defect-badges">
      {defects.map((d) => <Badge key={d} tone="warning" className="bg-background/85 backdrop-blur" title="Detected in this image. Open it and use Why? to fix it."><AlertTriangle className="mr-1 size-3" />{defectLabel(d)}</Badge>)}
    </span>
  );
}

/** "1 · Closest to your taste" on the best draft, the plain rank on the others; the reason is the tooltip (D12). */
export function RankMark({ rank, reason, short }: { rank?: number | null; reason?: string | null; short?: boolean }) {
  if (!rank) return null;
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-sm bg-background/85 px-1.5 py-0.5 text-xs backdrop-blur", rank === 1 ? "text-accent" : "text-muted-foreground")}
      title={reason ?? undefined} data-testid={rank === 1 ? "closest-mark" : "rank-mark"} data-rank={rank}>
      <span className="font-mono tabular-nums">{rank}</span>{rank === 1 && <span>{short ? "Closest" : "Closest to your taste"}</span>}
    </span>
  );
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

/**
 * Rate a generated image. The rating joins the taste signal ledger for the profile the image was
 * made with (and the next rebuild); a first approval or favourite among a set of drafts also
 * settles the app's prediction for that set. With `image`, a fourth control opens the image to
 * mark the part of it someone likes or dislikes.
 */
export function RateButtons({ workspaceId, generationId, assetId, rating, onRated, image }: { workspaceId: string; generationId?: string; assetId: string; rating: string | null; onRated?: () => void; image?: { url: string; alt: string } }) {
  const [marking, setMarking] = useState(false);
  async function rate(r: "approved" | "rejected" | "favorite") {
    try {
      await apiFetch("/api/taste/feedback", { method: "POST", body: JSON.stringify({ workspace_id: workspaceId, generation_id: generationId, asset_id: assetId, rating: r }) });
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
      {image && (
        <>
          <button type="button" onClick={() => setMarking(true)} aria-label="Mark a part you like or dislike" title="Mark a part you like or dislike" data-testid="rate-region"
            className="rounded-full bg-white/90 p-1.5 shadow hover:bg-white">
            <Crosshair className="size-4" />
          </button>
          <Dialog open={marking} onOpenChange={setMarking}>
            {marking && (
              <DialogContent title="What do you like or dislike here?" description="Mark a part of the image. Atelier uses it the next time this taste profile rebuilds." wide>
                <RegionMarker workspaceId={workspaceId} assetId={assetId} src={image.url} alt={image.alt} editable />
              </DialogContent>
            )}
          </Dialog>
        </>
      )}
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
  // Atelier's guess at the pick (A22). Asked once per set of drafts, and only until someone has picked.
  // The workspace comes from the generation because this grid is also shown outside the workspace shell (onboarding).
  const picked = g?.outputs.some((o) => o.rating === "approved" || o.rating === "favorite") ?? false;
  const guess = useQuery({
    queryKey: ["taste-predicted-pick", g?.workspace_id, generationId],
    queryFn: () => apiFetch<{ prediction: DraftPrediction | null }>("/api/taste/predict", { method: "POST", body: JSON.stringify({ workspace_id: g!.workspace_id, generation_id: generationId }) }),
    enabled: g?.status === "done" && g.outputs.length >= 2 && !picked,
    staleTime: Infinity,
    retry: false,
  }).data?.prediction;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  const n = g?.num_outputs ?? 4;
  const ratio = g ? g.width / g.height : 4 / 5;
  const cols = { 2: "grid-cols-2", 3: "grid-cols-2 md:grid-cols-3", 4: "grid-cols-2 md:grid-cols-4" }[columns];
  if (g?.status === "failed" && g.error === "Cancelled") return <p className="rounded-lg border border-border px-4 py-6 text-center text-sm text-muted-foreground" data-testid="generation-cancelled">Cancelled. Your credits were refunded.</p>;
  if (g?.status === "failed") return <ErrorState title="Generation failed — your credits were refunded" error={g.error ?? undefined} />;
  const running = g?.status === "queued" || g?.status === "running";
  return (
    <>
    <div className={cn("grid gap-3", cols)} data-testid="generation-grid" data-status={g?.status ?? "loading"}>
      {g?.status === "done"
        ? byRank(g.outputs).map((o) => (
            <figure key={o.id} className={cn("group relative overflow-hidden rounded-lg border bg-white", selected?.has(o.id) && "ring-2 ring-accent")} data-testid="gen-output">
              <button type="button" className="block w-full" onClick={() => (selectable ? onToggle?.(o.id) : onOpen?.(o))} aria-label={selectable ? "Select image" : "Open image"}>
                <img src={o.thumb_url} alt={o.caption ?? "Generated image"} className="w-full" style={{ aspectRatio: `${o.width ?? g.width}/${o.height ?? g.height}` }} />
              </button>
              <figcaption className="absolute inset-x-0 top-0 flex items-start justify-between gap-2 p-2">
                <span className="flex flex-col items-start gap-1">
                  <BrandMatchBadge score={o.brand_match} flagged={o.flagged} review={o.review} />
                  <RankMark rank={o.rank} reason={o.rank_reason} />
                  <DefectBadges defects={o.defects} />
                </span>
                {selectable && <input type="checkbox" checked={selected?.has(o.id) ?? false} onChange={() => onToggle?.(o.id)} aria-label="Pick" className="size-4" />}
              </figcaption>
              {guess && !picked && !guess.chosen_id && guess.predicted_id === o.id && (
                <span className="pointer-events-none absolute bottom-2 left-2"><PredictedPickMark prediction={guess} /></span>
              )}
              <div className="absolute inset-x-0 bottom-0 flex justify-end p-2 opacity-100 transition md:opacity-0 md:group-hover:opacity-100">
                <RateButtons workspaceId={g.workspace_id} generationId={g.id} assetId={o.id} rating={o.rating} image={{ url: o.url, alt: o.caption ?? "Generated image" }}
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
    {running && g && <CancelButton generationId={g.id} credits={g.credits_used} />}
    {g?.status === "done" && Boolean(g.alternates?.length) && <MoreDrafts alternates={g.alternates!} onOpen={onOpen} />}
    </>
  );
}

/** Stop a generation that has not finished. The reserved credits come back. */
export function CancelButton({ generationId, credits, className }: { generationId: string; credits?: number; className?: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function cancel() {
    setBusy(true);
    try {
      const r = await apiFetch<{ cancelled: boolean }>(`/api/generations/${generationId}/cancel`, { method: "POST" });
      toast.success(r.cancelled ? "Cancelled. Your credits were refunded." : "It had already finished.");
      void qc.invalidateQueries({ queryKey: ["generation", generationId] });
      void qc.invalidateQueries({ queryKey: ["credits"] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" onClick={cancel} disabled={busy} data-testid="cancel-generation"
      className={cn("mt-3 text-xs text-muted-foreground underline decoration-ink/20 underline-offset-4 hover:text-ink disabled:opacity-50", className)}>
      Cancel{credits ? ` and refund ${credits} credit${credits === 1 ? "" : "s"}` : ""}
    </button>
  );
}

/** Drafts the review replaced with a better attempt: still here, one click away (D13). */
function MoreDrafts({ alternates, onOpen }: { alternates: NonNullable<Generation["alternates"]>; onOpen?: (o: GenOutput) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3" data-testid="more-drafts">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-ink">
        More drafts ({alternates.length}) <ChevronDown className={cn("size-3.5 transition", open && "rotate-180")} />
      </button>
      {open && (
        <div className="mt-2">
          <p className="mb-2 text-xs text-muted-foreground">The review replaced these with a second attempt. They were not charged again.</p>
          <div className="flex flex-wrap gap-2">
            {alternates.map((a) => (
              <button key={a.id} type="button" aria-label="Open draft" onClick={() => onOpen?.({ ...a, palette: null, tags: [], brand_match: null, flagged: false, rating: null })} className="overflow-hidden rounded-md">
                <img src={a.thumb_url} alt={a.caption ?? "Earlier draft"} className="h-24 w-auto" loading="lazy" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
