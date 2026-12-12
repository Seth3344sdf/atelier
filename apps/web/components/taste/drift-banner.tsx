"use client";
/** A16: the calm "your taste seems to be moving" notice on the Brand page, with Update, Keep and Not now. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import type { DriftReport } from "@/lib/taste/drift";
import { DIMENSION_LABEL } from "@/lib/taste/model";

interface DriftResponse { report: DriftReport; show: boolean; thresholds: { min_likes: number; score: number } }

export function DriftBanner({ trackId, onChanged }: { trackId: string; onChanged: () => void }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["taste-drift", ws.id, trackId], queryFn: () => apiFetch<DriftResponse>(`/api/taste/drift?workspace_id=${ws.id}&track_id=${trackId}`), staleTime: 60_000 });
  // Quiet by design: while loading, on error, or when nothing is moving, the page simply has no banner.
  if (!q.data?.show || !q.data.report.headline) return null;
  const r = q.data.report;
  const editor = canEdit(ws);

  async function act(action: "update" | "keep" | "snooze") {
    setBusy(action);
    try {
      await apiFetch("/api/taste/drift", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, track_id: trackId, action }) });
      toast.success(action === "update" ? "Profile updated from your recent choices" : action === "keep" ? "Kept as it is. This will not come up again." : "Okay. Atelier will ask again in a week.");
      await qc.invalidateQueries({ queryKey: ["taste-drift", ws.id, trackId] });
      if (action === "update") onChanged();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="mb-8 rounded-lg border border-accent/30 bg-accent/5 px-5 py-4" role="status" aria-label="Your taste is changing" data-testid="drift-banner">
      <p className="font-serif text-[22px] leading-snug" data-testid="drift-headline">{r.headline}</p>
      <p className="mt-1 text-sm text-muted-foreground">
        From the {r.likes} images you most recently saved or liked{r.rejections ? ` and ${r.rejections} you rejected` : ""}, compared with the profile as it stands.{" "}
        <button className="underline underline-offset-4" onClick={() => setOpen(!open)} aria-expanded={open} data-testid="drift-details-toggle">{open ? "Hide the detail" : "See what changed"}</button>
      </p>
      {open && (
        <ul className="mt-3 grid gap-1.5 text-sm" data-testid="drift-details">
          {r.palette && r.palette.toward.length > 0 && (
            <li className="flex flex-wrap items-center gap-2">
              Colours that keep appearing and are not in the palette:
              {r.palette.toward.map((t) => <span key={t.hex} className="inline-flex items-center gap-1 font-mono text-xs"><span className="size-3.5 rounded-sm border border-border" style={{ background: t.hex }} />{t.hex.toUpperCase()}</span>)}
            </li>
          )}
          {r.newSubjects.length > 0 && <li>New recurring subjects: {r.newSubjects.map((s) => `${s.term} (${s.count} images)`).join(", ")}.</li>}
          {r.rejectedRules.map((x) => <li key={x.rule}>The {DIMENSION_LABEL[x.dimension].toLowerCase()} rule “{x.rule}” describes {x.count} images you rejected.</li>)}
        </ul>
      )}
      {editor && (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => act("update")} loading={busy === "update"} disabled={busy !== null} data-testid="drift-update">Update the profile</Button>
          <Button size="sm" variant="outline" onClick={() => act("keep")} loading={busy === "keep"} disabled={busy !== null} data-testid="drift-keep">Keep it as it is</Button>
          <Button size="sm" variant="ghost" onClick={() => act("snooze")} loading={busy === "snooze"} disabled={busy !== null} data-testid="drift-snooze">Not now</Button>
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">Updating rebuilds the profile with your recent choices counting three times as much. It makes a new version; the current one stays in the history and can be restored.</p>
    </section>
  );
}
