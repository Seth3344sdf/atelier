"use client";
/**
 * A15 "Why this fits" and the attribute corrections (addendum 7), in one dialog.
 *
 *   <WhyThisFits assetId={id} trackId={trackIdOrNull} thumbUrl={url} />
 *
 * Renders a small "Why this fits" button; mount it wherever an image is shown beside a taste
 * (recommendations, ranked drafts, the library detail). The local explanation is free; "Ask
 * Claude" spends one request and is labelled as such.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { ErrorState, Input, Select, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import type { FitExplanation } from "@/lib/taste/explain";
import { ATTRIBUTE_LABEL, ATTRIBUTE_OPTIONS, type AttributeKey } from "@/lib/taste/features";
import { DIMENSION_LABEL } from "@/lib/taste/model";
import type { AttributeRow } from "@/lib/taste/insights";

export function WhyThisFits({ assetId, trackId, thumbUrl, label = "Why this fits", className }: { assetId: string; trackId?: string | null; thumbUrl?: string; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className={className ?? "text-xs underline underline-offset-4"} data-testid="why-fits-open">{label}</button>
      </DialogTrigger>
      {open && (
        <DialogContent title="Why this fits" description="What Atelier compared, and what it is less sure about." wide>
          <FitPanel assetId={assetId} trackId={trackId ?? null} thumbUrl={thumbUrl} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function FitPanel({ assetId, trackId, thumbUrl }: { assetId: string; trackId: string | null; thumbUrl?: string }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const key = ["taste-fit", ws.id, trackId, assetId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => apiFetch<{ fit: FitExplanation; track: { name: string } }>("/api/taste/explain", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, track_id: trackId ?? undefined, asset_id: assetId }) }),
  });
  async function askClaude() {
    setAsking(true);
    try {
      const r = await apiFetch<{ fit: FitExplanation; track: { name: string } }>("/api/taste/explain", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, track_id: trackId ?? undefined, asset_id: assetId, claude: true }) });
      qc.setQueryData(key, r);
      if (r.fit.source === "local") toast.info("Claude is not available right now, so this is still the basic comparison.");
    } catch (e) {
      toast.error(e);
    } finally {
      setAsking(false);
    }
  }
  return (
    <div className="grid gap-6 md:grid-cols-[200px_1fr]" data-testid="why-fits">
      {thumbUrl ? <img src={thumbUrl} alt="" className="w-full rounded-md object-cover" /> : <div />}
      <div className="min-w-0">
        {q.isLoading ? <Skeleton className="h-40" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.data && (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="eyebrow text-muted-foreground" data-testid="fit-source">
                {q.data.fit.source === "claude" ? "Claude looked at the image" : "Basic comparison: colours, described attributes and overall look"}
              </p>
              {q.data.fit.score !== null && <p className="text-sm tabular-nums text-muted-foreground" data-testid="fit-score">Match with {q.data.track.name}: {Math.round(q.data.fit.score * 100)}%</p>}
            </div>
            {q.data.fit.reasons.length === 0 ? (
              <p className="mt-3 text-sm" data-testid="fit-no-reasons">Nothing in this image could be tied to a rule or a colour of {q.data.track.name}.</p>
            ) : (
              <ul className="mt-3 grid gap-2.5 text-sm leading-relaxed" data-testid="fit-reasons">
                {q.data.fit.reasons.map((r, i) => (
                  <li key={i} className="flex gap-2.5" data-testid="fit-reason" data-kind={r.kind}>
                    {r.hex ? <span className="mt-1 size-3.5 shrink-0 rounded-sm border border-border" style={{ background: r.hex }} aria-hidden /> : <span className="mt-2 size-1.5 shrink-0 rounded-full bg-success" aria-hidden />}
                    <span>
                      {r.text}
                      {/* Claude's sentence does not quote the rule it rests on, so name it. */}
                      {r.rule && !r.text.includes(r.rule.slice(0, 24)) && <span className="block text-xs text-muted-foreground" data-testid="fit-reason-rule">{r.dimension ? `${DIMENSION_LABEL[r.dimension]} rule` : "Rule"}: “{r.rule}”</span>}
                      {r.hex && !r.text.toLowerCase().includes(r.hex.toLowerCase()) && <span className="block font-mono text-xs text-muted-foreground">Palette colour {r.hex.toUpperCase()}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {q.data.fit.thin && q.data.fit.reasons.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Only {q.data.fit.reasons.length} reason could be checked, so treat this as a weak match.</p>}
            {q.data.fit.caution && (
              <div className="mt-4 border-l-2 border-warning/60 pl-3 text-sm leading-relaxed" data-testid="fit-caution">
                <p className="eyebrow text-warning">Why it might not</p>
                <p className="mt-1">{q.data.fit.caution.text}</p>
                {q.data.fit.caution.rule && !q.data.fit.caution.text.includes(q.data.fit.caution.rule.slice(0, 24)) && <p className="mt-0.5 text-xs text-muted-foreground">{q.data.fit.caution.dimension ? `${DIMENSION_LABEL[q.data.fit.caution.dimension]} rule` : "Rule"}: “{q.data.fit.caution.rule}”</p>}
              </div>
            )}
            <p className="mt-4 text-xs text-muted-foreground">
              Checked against {q.data.fit.basis.rules} rules and {q.data.fit.basis.colours} colours{q.data.fit.basis.pairs ? `, and ${q.data.fit.basis.pairs} past comparisons` : ""}.
            </p>
            {q.data.fit.source === "local" && (
              <Button size="sm" variant="outline" className="mt-3" onClick={askClaude} loading={asking} data-testid="fit-ask-claude">Ask Claude to look at the image (1 request)</Button>
            )}
          </>
        )}
        <Attributes assetId={assetId} onChanged={() => void qc.invalidateQueries({ queryKey: key })} />
      </div>
    </div>
  );
}

function Attributes({ assetId, onChanged }: { assetId: string; onChanged: () => void }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const [editing, setEditing] = useState<AttributeKey | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const key = ["taste-attributes", ws.id, assetId];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<{ attributes: AttributeRow[] }>(`/api/taste/attributes?workspace_id=${ws.id}&asset_id=${assetId}`) });
  async function save(k: AttributeKey) {
    setBusy(true);
    try {
      const r = await apiFetch<{ attributes: AttributeRow[] }>("/api/taste/attributes", { method: "PUT", body: JSON.stringify({ workspace_id: ws.id, asset_id: assetId, key: k, value }) });
      qc.setQueryData(key, r);
      setEditing(null);
      toast.success("Corrected. Atelier will use your reading from now on.");
      onChanged();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  const sure = (c: number) => (c >= 0.99 ? "corrected by a person" : c >= 0.85 ? "measured" : c >= 0.6 ? "fairly sure" : "a guess");
  return (
    <section className="mt-7 border-t border-border pt-5" aria-label="What Atelier reads in this image" data-testid="attributes">
      <h3 className="text-sm font-medium">What Atelier reads in this image</h3>
      <p className="mt-1 text-xs text-muted-foreground">Each reading shows how sure it is and what produced it. Correct anything that is wrong: corrections replace the reading in explanations, predictions and recommendations.</p>
      {q.isLoading ? <Skeleton className="mt-3 h-24" /> : q.error ? <div className="mt-3"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div> : q.data!.attributes.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">This image has not been analysed yet.</p>
      ) : (
        <ul className="mt-3 grid gap-2 text-sm">
          {q.data!.attributes.map((a) => (
            <li key={a.key} className="grid grid-cols-[9rem_1fr_auto] items-start gap-3" data-testid="attribute" data-key={a.key} data-source={a.source}>
              <span className="text-muted-foreground">{ATTRIBUTE_LABEL[a.key]}</span>
              {editing === a.key ? (
                <span className="flex flex-wrap items-center gap-2">
                  {ATTRIBUTE_OPTIONS[a.key] ? (
                    <Select aria-label={`Correct ${ATTRIBUTE_LABEL[a.key]}`} className="h-8" value={value} onChange={(e) => setValue(e.target.value)} data-testid="attribute-input">{ATTRIBUTE_OPTIONS[a.key]!.map((o) => <option key={o} value={o}>{o}</option>)}</Select>
                  ) : (
                    <Input aria-label={`Correct ${ATTRIBUTE_LABEL[a.key]}`} className="h-8 w-64" maxLength={240} value={value} onChange={(e) => setValue(e.target.value)} data-testid="attribute-input" />
                  )}
                  <Button size="sm" onClick={() => save(a.key)} loading={busy} disabled={!value.trim()} data-testid="attribute-save">Save</Button>
                  <button className="text-xs underline underline-offset-4" onClick={() => setEditing(null)}>Cancel</button>
                </span>
              ) : (
                <span className="min-w-0">
                  <span data-testid="attribute-value">{a.value}</span>
                  <span className="block text-xs text-muted-foreground" data-testid="attribute-meta">
                    {sure(a.confidence)} ({Math.round(a.confidence * 100)}%) · {a.source === "correction" ? `was “${a.original_value ?? "nothing"}” from ${a.model_version}` : a.model_version === "local" ? "local analyser, no vision model" : a.model_version}
                  </span>
                </span>
              )}
              {editor && editing !== a.key && <button className="text-xs underline underline-offset-4" onClick={() => { setEditing(a.key); setValue(a.value); }} data-testid="attribute-edit">Correct</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
