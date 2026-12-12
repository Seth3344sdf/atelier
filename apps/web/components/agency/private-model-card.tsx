"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, ErrorState, Skeleton, Textarea } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";

interface Status {
  training_enabled: boolean;
  eligible_images: number;
  minimum_images: number;
  requests: { id: string; note: string | null; status: string; owned_training_assets: number; created_at: string }[];
}

/** Explains private models honestly (nothing is trained today) and records an "ask about one" request. */
export function PrivateModelCard() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const key = ["private-model", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Status>(`/api/agency/private-model?workspace_id=${ws.id}`) });
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  async function ask() {
    setBusy(true);
    try {
      await apiFetch("/api/agency/private-model", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, note: note.trim() || undefined }) });
      toast.success("Request recorded. We will be in touch by email.");
      setNote("");
      void qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="grid gap-3 p-6" data-testid="private-model-card">
      <h2 className="font-serif text-[26px] leading-tight">A private model for your brand</h2>
      <p className="max-w-2xl text-sm text-muted-foreground">
        For brands with a large library of their own imagery, a model trained only on that imagery can hold a look more tightly than references alone. It is not available to switch on yourself, and it only makes sense above a certain volume of work.
        If we build one for you it is trained only on images you marked as owned and allowed for AI training, it is used only by this workspace, and it is never shared or pooled with anyone else&apos;s. Saved web images and stock are never used.
      </p>
      {q.isLoading ? <Skeleton className="h-16" /> : q.error || !q.data ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <>
          <p className="text-sm" data-testid="private-model-eligible">
            {q.data.eligible_images} image{q.data.eligible_images === 1 ? "" : "s"} in this workspace {q.data.eligible_images === 1 ? "is" : "are"} marked owned and allowed for training.
            {q.data.eligible_images < q.data.minimum_images ? ` A model needs at least ${q.data.minimum_images}; mark your own images in the Library.` : ""}
            <span className="text-muted-foreground"> Training is {q.data.training_enabled ? "enabled on this deployment, but no model is trained until we agree it with you" : "switched off on this deployment"}.</span>
          </p>
          {canEdit(ws) && (
            <div className="grid max-w-xl gap-2">
              <label htmlFor="pm-note" className="text-sm font-medium">Tell us about your volume and what you need <span className="font-normal text-muted-foreground">(optional)</span></label>
              <Textarea id="pm-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="min-h-16" data-testid="private-model-note" />
              <div><Button variant="outline" onClick={ask} loading={busy} data-testid="private-model-ask">Ask about a private model</Button></div>
            </div>
          )}
          {q.data.requests.length > 0 && (
            <ul className="grid gap-1 text-sm text-muted-foreground" data-testid="private-model-requests">
              {q.data.requests.map((r) => <li key={r.id}>Asked on {formatDate(r.created_at)} ({r.owned_training_assets} eligible images then): {r.status === "requested" ? "received, not yet answered" : r.status}</li>)}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
