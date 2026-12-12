"use client";
/**
 * A22: the predicted pick, for anywhere a set of drafts is shown.
 *
 *   const pick = usePredictedPick(generationId);          // asks once per generation; cached
 *   ...
 *   {pick?.predicted_id === output.id && <PredictedPickMark prediction={pick} />}
 *
 * The prediction is stored on the server the first time it is asked for, before any draft is
 * rated, and is never remade. The mark is deliberately quiet: a small label, no colour change to
 * the draft, so it does not steer the choice more than it has to.
 */
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import type { DraftPrediction } from "@/lib/taste/predict";

export function usePredictedPick(generationId: string | null | undefined, opts: { claude?: boolean } = {}): DraftPrediction | null {
  const ws = useWorkspace();
  const q = useQuery({
    queryKey: ["taste-predicted-pick", ws.id, generationId],
    queryFn: () => apiFetch<{ prediction: DraftPrediction | null }>("/api/taste/predict", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, generation_id: generationId, claude: opts.claude }) }),
    enabled: Boolean(generationId),
    staleTime: Infinity,
    retry: false,
  });
  return q.data?.prediction ?? null;
}

export function PredictedPickMark({ prediction, className }: { prediction: Pick<DraftPrediction, "confidence" | "decided_by" | "reason">; className?: string }) {
  const sure = prediction.decided_by === "model" && prediction.confidence !== null ? ` (${Math.round(prediction.confidence * 100)}% sure)` : "";
  return (
    <span
      className={className ?? "rounded-sm bg-[#08080a]/75 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.12em] text-paper"}
      title={`${prediction.decided_by === "brand_match" ? "Closest to the profile. There is no pick history yet." : prediction.reason ?? "From past picks."}${sure}`}
      data-testid="predicted-pick"
    >
      Atelier&rsquo;s guess
    </span>
  );
}
