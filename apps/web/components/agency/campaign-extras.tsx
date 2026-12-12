"use client";
/** Campaign actions built by the agency task: seasonal versions, the social grid preview, presentations and designer briefs. */
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Copy, FileText, Presentation, Snowflake } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Select, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

export const SEASON_OPTIONS = ["Spring", "Summer", "Autumn", "Winter", "Holiday", "New Year", "Valentine's Day", "Back to school", "Black Friday"];
const SEASONAL_MAX = 6;

export function SeasonalDialog({ open, onOpenChange, campaignId, images }: { open: boolean; onOpenChange: (o: boolean) => void; campaignId: string; images: { id: string; thumb_url: string }[] }) {
  const ws = useWorkspace();
  const router = useRouter();
  const [season, setSeason] = useState("Winter");
  const [custom, setCustom] = useState("");
  const [note, setNote] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setPicked(images.slice(0, SEASONAL_MAX).map((i) => i.id));
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const name = season === "other" ? custom.trim() : season;
  async function create() {
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ id: string }>(`/api/campaigns/${campaignId}`, { method: "POST", body: JSON.stringify({ action: "seasonal", season: name, note: note.trim() || undefined, asset_ids: picked }) });
      toast.success(`${name} version started`);
      router.push(`/w/${ws.slug}/campaigns/${r.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start the seasonal version");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent title="Seasonal version" description="Makes a new campaign linked to this one. Each chosen image is restyled for the season; its composition and product stay as they are.">
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="season">Season or occasion</Label>
              <Select id="season" value={season} onChange={(e) => setSeason(e.target.value)} data-testid="season-select">
                {SEASON_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                <option value="other">Something else</option>
              </Select>
              {season === "other" && <Input aria-label="Name the occasion" value={custom} onChange={(e) => setCustom(e.target.value)} maxLength={40} placeholder="Mother's Day" data-testid="season-custom" />}
            </div>
            <div className="grid gap-1.5"><Label htmlFor="season-note">Direction <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id="season-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={400} className="min-h-16" placeholder="Frosted glass, cold morning light" /></div>
            <div>
              <p className="mb-2 text-sm font-medium">Images to restyle <span className="font-normal text-muted-foreground">(up to {SEASONAL_MAX})</span></p>
              <ul className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                {images.map((i) => {
                  const on = picked.includes(i.id);
                  return (
                    <li key={i.id}>
                      <button type="button" aria-pressed={on} data-testid="season-image" disabled={!on && picked.length >= SEASONAL_MAX}
                        onClick={() => setPicked((s) => (on ? s.filter((x) => x !== i.id) : [...s, i.id]))}
                        className={cn("block w-full overflow-hidden rounded-md border-2 disabled:opacity-40", on ? "border-ink" : "border-transparent opacity-60")}>
                        <img src={i.thumb_url} alt="" className="aspect-square w-full object-cover" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
            {error && <p role="alert" className="text-sm text-danger" data-testid="season-error">{error}</p>}
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-muted-foreground">Costs {picked.length} credit{picked.length === 1 ? "" : "s"}: one per image.</p>
              <Button onClick={create} loading={busy} disabled={picked.length === 0 || name.length < 2} data-testid="season-create"><Snowflake /> Make the {name || "seasonal"} version · {picked.length} credit{picked.length === 1 ? "" : "s"}</Button>
            </div>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}

/** Nine squares as they will sit on a profile grid, in the order they were made. */
export function SocialGridPreview({ images }: { images: { id: string; thumb_url: string }[] }) {
  const nine = images.slice(0, 9);
  return (
    <section aria-label="Grid preview" className="mb-10" data-testid="social-grid">
      <h2 className="font-serif text-[22px] leading-tight">Grid preview</h2>
      <p className="mb-3 text-sm text-muted-foreground">{nine.length < 9 ? `${nine.length} of 9 squares so far. The preview fills in as they finish.` : "The nine squares as a 3×3 grid, the way they will sit on a profile."}</p>
      <ul className="grid w-full max-w-md grid-cols-3 gap-0.5 overflow-hidden rounded-md bg-muted">
        {Array.from({ length: 9 }, (_, i) => (
          <li key={i} className="aspect-square bg-muted">
            {nine[i] && <img src={nine[i]!.thumb_url} alt={`Grid image ${i + 1}`} className="size-full object-cover" data-testid="social-grid-image" />}
          </li>
        ))}
      </ul>
    </section>
  );
}

interface Created { id: string; url: string; expires_at: string }

/** "Presentation" and "Brief for a designer": each makes a private link to a clean, printable page. */
export function DocumentButtons({ campaignId, favourites }: { campaignId?: string; favourites?: number }) {
  const ws = useWorkspace();
  const [open, setOpen] = useState<"brief" | "presentation" | null>(null);
  const [intro, setIntro] = useState("");
  const [notes, setNotes] = useState("");
  const [steps, setSteps] = useState("");
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  function start(kind: "brief" | "presentation") {
    setOpen(kind);
    setCreated(null);
    setError(null);
  }
  async function create() {
    setBusy(true);
    setError(null);
    try {
      const body = open === "presentation"
        ? { type: "presentation", workspace_id: ws.id, campaign_id: campaignId, intro: intro.trim() || undefined, next_steps: steps.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 8), passcode: passcode || undefined }
        : { type: "brief", workspace_id: ws.id, campaign_id: campaignId ?? null, notes: notes.trim() || undefined, passcode: passcode || undefined };
      setCreated(await apiFetch<Created>("/api/agency/documents", { method: "POST", body: JSON.stringify(body) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not make the document");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {campaignId && <Button variant="outline" size="sm" onClick={() => start("presentation")} disabled={!favourites} title={favourites ? undefined : "Pick favourites first"} data-testid="make-presentation"><Presentation /> Presentation</Button>}
      <Button variant="outline" size="sm" onClick={() => start("brief")} data-testid="make-brief"><FileText /> Brief for a designer</Button>
      <Dialog open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        {open && (
          <DialogContent title={created ? "Link ready" : open === "presentation" ? "Presentation" : "Brief for a designer"}
            description={created ? undefined : open === "presentation"
              ? "A clean page with a cover, the idea, the favourite images, the sizes and next steps, under your agency's name and colour. No Atelier branding. Private link; print it or save it as a PDF."
              : "A clean page built from the brand kit, taste rules, palette, type, references you own, and the deliverables with sizes. Private link; print it or save it as a PDF."}>
            {created ? (
              <div className="grid gap-4" data-testid="doc-created">
                <p className="text-sm text-muted-foreground">Anyone with this link can open the page until {new Date(created.expires_at).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}. Switch it off under Approvals.</p>
                <div className="flex items-center gap-2">
                  <Input readOnly value={created.url} aria-label="Document link" onFocus={(e) => e.currentTarget.select()} className="font-mono text-[12px]" data-testid="doc-url" />
                  <Button onClick={() => navigator.clipboard.writeText(created.url).then(() => toast.success("Link copied"), () => toast.error("Could not copy"))}><Copy /> Copy</Button>
                </div>
                <div className="flex justify-end gap-2"><Button variant="outline" asChild><a href={created.url} target="_blank" rel="noreferrer" data-testid="doc-open">Open</a></Button><Button onClick={() => setOpen(null)}>Done</Button></div>
              </div>
            ) : (
              <div className="grid gap-4">
                {open === "presentation" ? (
                  <>
                    <div className="grid gap-1.5"><Label htmlFor="doc-intro">Opening line <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id="doc-intro" value={intro} onChange={(e) => setIntro(e.target.value)} maxLength={800} className="min-h-16" data-testid="doc-intro" /></div>
                    <div className="grid gap-1.5"><Label htmlFor="doc-steps">Next steps <span className="font-normal text-muted-foreground">(one per line; leave empty for the standard three)</span></Label><Textarea id="doc-steps" value={steps} onChange={(e) => setSteps(e.target.value)} className="min-h-20" /></div>
                  </>
                ) : (
                  <div className="grid gap-1.5"><Label htmlFor="doc-notes">Notes for the designer <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id="doc-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1500} className="min-h-20" data-testid="doc-notes" /></div>
                )}
                <div className="grid gap-1.5"><Label htmlFor="doc-pass">Passcode <span className="font-normal text-muted-foreground">(optional unless your workspace requires one)</span></Label><Input id="doc-pass" value={passcode} onChange={(e) => setPasscode(e.target.value)} maxLength={64} autoComplete="off" placeholder="At least 4 characters" /></div>
                {error && <p role="alert" className="text-sm text-danger" data-testid="doc-error">{error}</p>}
                <div className="flex justify-end"><Button onClick={create} loading={busy} disabled={passcode.length > 0 && passcode.length < 4} data-testid="doc-create">Make the link</Button></div>
              </div>
            )}
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
