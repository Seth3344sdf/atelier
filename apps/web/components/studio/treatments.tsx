"use client";
/**
 * Treatments (D19): save the steps that made this version, then apply them to a selection of
 * images. Each image is its own edit with its own result; progress is shown per image.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Check, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, Input, Progress, Skeleton, Spinner } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import type { Treatment } from "@/lib/editor/treatments";
import { AssetPicker, type PickedAsset } from "./asset-picker";
import type { Generation } from "./generation-grid";

interface Row { asset: PickedAsset; status: "waiting" | "working" | "done" | "failed"; result?: { id: string; thumb_url: string }; error?: string }
type ApplyResponse = { status: "queued"; generation_id: string } | { status: "done"; version: { asset_id: string } };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function Treatments({ assetId, canSave, tasteTrack, disabled }: { assetId: string; canSave: boolean; tasteTrack: string | null; disabled: boolean }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["treatments", ws.id], queryFn: () => apiFetch<{ treatments: Treatment[] }>(`/api/editor/treatments?workspace_id=${ws.id}`) });
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState<Treatment | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const t = await apiFetch<Treatment>("/api/editor/treatments", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, name: name.trim(), asset_id: assetId, taste_track_id: tasteTrack }) });
      toast.success(`Saved “${t.name}”: ${t.summary}`);
      setName("");
      void qc.invalidateQueries({ queryKey: ["treatments", ws.id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  }

  async function apply(t: Treatment, assets: PickedAsset[]) {
    if (assets.length === 0) return;
    let state: Row[] = assets.map((asset) => ({ asset, status: "waiting" }));
    const set = (i: number, patch: Partial<Row>) => { state = state.map((r, j) => (j === i ? { ...r, ...patch } : r)); setRows(state); };
    setRows(state);
    setRunning(true);
    for (const [i, a] of assets.entries()) {
      set(i, { status: "working" });
      try {
        const r = await apiFetch<ApplyResponse>("/api/editor/treatments/apply", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, treatment_id: t.id, asset_id: a.id, idempotency_key: `treat-${t.id}-${a.id}-${Date.now()}` }) });
        let resultId: string | null = r.status === "done" ? r.version.asset_id : null;
        if (r.status === "queued") {
          for (let tries = 0; tries < 200 && !resultId; tries++) {
            await sleep(1500);
            const g = await apiFetch<Generation>(`/api/generations/${r.generation_id}`);
            if (g.status === "done") resultId = g.outputs[0]?.id ?? null;
            if (g.status === "failed") throw new Error(g.error === "Cancelled" ? "Cancelled" : `Failed, credit refunded${g.error ? `: ${g.error}` : ""}`);
            if (g.status === "done" && !resultId) throw new Error("No result came back");
          }
        }
        if (!resultId) throw new Error("Timed out");
        const out = await apiFetch<{ id: string; thumb_url: string }>(`/api/assets/${resultId}`);
        set(i, { status: "done", result: { id: out.id, thumb_url: out.thumb_url } });
      } catch (e) {
        set(i, { status: "failed", error: e instanceof Error ? e.message : "Failed" });
      }
    }
    setRunning(false);
    void qc.invalidateQueries({ queryKey: ["credits", ws.id] });
    void qc.invalidateQueries({ queryKey: ["editor", ws.id] });
  }

  const done = rows.filter((r) => r.status === "done" || r.status === "failed").length;
  return (
    <div className="grid gap-5 text-[13px]" data-testid="treatments">
      <p className="leading-relaxed text-muted-foreground">A treatment is the look you built here, saved as steps: instructions, light, restyle, grade and text. Selections and size changes are left out, because they belong to one image.</p>
      {canSave ? (
        <div className="flex gap-2">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name this look" aria-label="Treatment name" maxLength={80} data-testid="treatment-name" />
          <Button onClick={save} loading={saving} disabled={disabled || name.trim().length === 0} data-testid="treatment-save">Save</Button>
        </div>
      ) : <p className="text-muted-foreground">Open an edited version to save its steps as a treatment.</p>}
      {q.isLoading ? <Skeleton className="h-16" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data!.treatments.length === 0 ? (
        <p className="text-muted-foreground" data-testid="treatments-empty">No treatments saved yet.</p>
      ) : (
        <ul className="grid gap-3">
          {q.data!.treatments.map((t) => (
            <li key={t.id} className="grid gap-1.5" data-testid="treatment">
              <div className="flex items-center gap-2">
                <span className="flex-1 truncate text-sm text-ink">{t.name}</span>
                <button type="button" aria-label={`Delete treatment ${t.name}`} disabled={disabled} className="p-1 text-muted-foreground hover:text-ink"
                  onClick={async () => { try { await apiFetch(`/api/editor/treatments?workspace_id=${ws.id}&id=${t.id}`, { method: "DELETE" }); void qc.invalidateQueries({ queryKey: ["treatments", ws.id] }); } catch (e) { toast.error(e); } }}>
                  <Trash2 className="size-3.5" />
                </button>
              </div>
              <p className="text-muted-foreground">{t.summary}</p>
              <Button size="sm" variant="outline" className="w-fit" disabled={disabled || running} onClick={() => setPicking(t)} data-testid="treatment-apply">
                Apply to images · {t.credits_per_image === 0 ? "free" : `${t.credits_per_image} credit${t.credits_per_image === 1 ? "" : "s"} each`}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {rows.length > 0 && (
        <div className="grid gap-2" data-testid="treatment-progress" aria-live="polite">
          <p className="flex items-center justify-between"><span>{running ? `Applying: ${done} of ${rows.length}` : `Finished: ${rows.filter((r) => r.status === "done").length} of ${rows.length} done`}</span>{!running && <button type="button" className="text-xs text-muted-foreground underline underline-offset-4" onClick={() => setRows([])}>Clear</button>}</p>
          <Progress value={(done / rows.length) * 100} />
          <ul className="grid gap-2">
            {rows.map((r) => (
              <li key={r.asset.id} className="flex items-center gap-3" data-testid="treatment-row" data-status={r.status}>
                <img src={r.asset.thumb_url} alt="" className="size-10 rounded-sm object-cover" />
                <span aria-hidden className="text-muted-foreground">→</span>
                {r.result ? <a href={`?image=${r.result.id}`} title="Open the result"><img src={r.result.thumb_url} alt="Result" className="size-10 rounded-sm object-cover" /></a> : <span className="flex size-10 items-center justify-center rounded-sm bg-muted">{r.status === "working" && <Spinner className="size-4" />}</span>}
                <span className={r.status === "failed" ? "text-danger" : "text-muted-foreground"}>
                  {r.status === "waiting" ? "Waiting" : r.status === "working" ? "Working…" : r.status === "done" ? <span className="flex items-center gap-1"><Check className="size-3.5 text-success" /> New version</span> : r.error}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <AssetPicker open={picking !== null} onOpenChange={(o) => !o && setPicking(null)} multiple max={12} title={picking ? `Apply “${picking.name}” to…` : "Apply to…"}
        onPick={(a) => { const t = picking; setPicking(null); if (t) void apply(t, a); }} />
    </div>
  );
}
