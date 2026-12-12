"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Archive, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, Input, Label, Skeleton, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";

interface PastCampaign { id: string; name: string; ran_on: string | null; results_note: string | null; created_at: string; image_count: number; thumb_urls: string[] }

/** Past campaigns as sources of the brand's taste: what was added, when it ran and how it did. */
export function PastCampaigns({ compact = false }: { compact?: boolean }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const key = ["past-campaigns", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<{ past_campaigns: PastCampaign[] }>(`/api/agency/past-campaigns?workspace_id=${ws.id}`) });
  const editor = canEdit(ws);
  async function remove(id: string, name: string) {
    if (!window.confirm(`Remove “${name}”? Its images stay in your library as past work.`)) return;
    try {
      await apiFetch(`/api/agency/past-campaigns?workspace_id=${ws.id}&id=${id}`, { method: "DELETE" });
      void qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(e);
    }
  }
  const list = q.data?.past_campaigns ?? [];
  return (
    <section aria-label="Past campaigns" data-testid="past-campaigns">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className={compact ? "font-serif text-[22px] leading-tight" : "font-serif text-[26px] leading-tight"}>Past campaigns</h2>
          <p className="max-w-xl text-sm text-muted-foreground">Work your brand has already run. Atelier learns the brand&apos;s taste from it; the images stay private to this workspace.</p>
        </div>
        {editor && <Button variant="outline" onClick={() => setOpen(true)} data-testid="add-past-campaign"><Plus /> Add a past campaign</Button>}
      </div>
      {q.isLoading ? <Skeleton className="h-24" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : list.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground" data-testid="past-campaigns-empty"><Archive className="mb-2 size-4" strokeWidth={1.5} />None yet. Add a campaign you ran before (images or a ZIP, a name, a date and how it did) and the taste profile rebuilds from it.</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2" data-testid="past-campaign-list">
          {list.map((p) => (
            <li key={p.id} className="rounded-lg border border-border bg-white p-4" data-testid="past-campaign">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="truncate font-medium">{p.name}</h3>
                  <p className="text-xs text-muted-foreground">{p.ran_on ? new Date(`${p.ran_on}T00:00:00`).toLocaleDateString(undefined, { year: "numeric", month: "long" }) : "No date"} · {p.image_count} image{p.image_count === 1 ? "" : "s"}</p>
                </div>
                {editor && <Button size="icon" variant="ghost" aria-label={`Remove ${p.name}`} onClick={() => remove(p.id, p.name)}><Trash2 /></Button>}
              </div>
              {p.results_note && <p className="mt-2 text-sm text-muted-foreground">{p.results_note}</p>}
              <div className="mt-3 grid grid-cols-6 gap-1">
                {p.thumb_urls.map((u) => <img key={u} src={u} alt="" className="aspect-square w-full rounded-sm object-cover" />)}
              </div>
            </li>
          ))}
        </ul>
      )}
      <AddPastCampaignDialog open={open} onOpenChange={setOpen} onAdded={() => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ["taste", ws.id] }); }} />
    </section>
  );
}

function AddPastCampaignDialog({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; onAdded: () => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState("");
  const [ranOn, setRanOn] = useState("");
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [owned, setOwned] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const zips = files.filter((f) => /\.zip$/i.test(f.name));
  const images = files.filter((f) => !/\.zip$/i.test(f.name));
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("workspace_id", ws.id);
      fd.set("name", name.trim());
      if (ranOn) fd.set("ran_on", ranOn);
      if (note.trim()) fd.set("results_note", note.trim());
      for (const f of images) fd.append("files", f);
      if (zips[0]) fd.set("zip", zips[0]);
      const r = await apiFetch<{ imported: number; duplicates: number; failed: { name: string; error: string }[]; rebuild_queued: boolean }>("/api/agency/past-campaigns", { method: "POST", body: fd });
      toast.success(`Added ${r.imported + r.duplicates} image${r.imported + r.duplicates === 1 ? "" : "s"}${r.failed.length ? `, ${r.failed.length} could not be read` : ""}. ${r.rebuild_queued ? "The taste profile is rebuilding." : ""}`);
      onAdded();
      onOpenChange(false);
      setName(""); setRanOn(""); setNote(""); setFiles([]); setOwned(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the campaign");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent title="Add a past campaign" description="Upload the images from a campaign your brand ran. They are stored as your brand's past work and the taste profile rebuilds from them.">
          <form onSubmit={submit} className="grid gap-4">
            <div className="grid gap-1.5"><Label htmlFor="pc-name">Campaign name</Label><Input id="pc-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required placeholder="Autumn 2025 launch" data-testid="past-name" /></div>
            <div className="grid gap-1.5"><Label htmlFor="pc-date">When it ran <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="pc-date" type="date" value={ranOn} onChange={(e) => setRanOn(e.target.value)} className="w-48" data-testid="past-date" /></div>
            <div className="grid gap-1.5"><Label htmlFor="pc-note">How it did <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id="pc-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className="min-h-16" placeholder="Best-performing set of the year; the close-ups outsold the wide shots" data-testid="past-note" /></div>
            <div className="grid gap-1.5">
              <Label htmlFor="pc-files">Images, or one ZIP of images</Label>
              <input id="pc-files" type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,.zip,application/zip" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} className="text-sm file:mr-3 file:rounded-md file:border file:border-border file:bg-transparent file:px-3 file:py-1.5 file:text-sm file:text-foreground" data-testid="past-files" />
              <p className="text-xs text-muted-foreground">Up to 60 images, 20MB each.{files.length > 0 ? ` Chosen: ${images.length} image${images.length === 1 ? "" : "s"}${zips.length ? ` and ${zips[0]!.name}` : ""}.` : ""}{zips.length > 1 ? " Only the first ZIP is used." : ""}</p>
            </div>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={owned} onChange={(e) => setOwned(e.target.checked)} className="mt-1" data-testid="past-owned" /> These are our brand&apos;s own images (our photos, ads or product shots), not images saved from elsewhere.</label>
            {error && <p role="alert" className="text-sm text-danger" data-testid="past-error">{error}</p>}
            <div className="flex justify-end"><Button type="submit" loading={busy} disabled={!name.trim() || files.length === 0 || !owned} data-testid="past-submit">Add campaign</Button></div>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
