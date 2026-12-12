"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AlertTriangle, CheckCircle2, Download } from "lucide-react";
import { SIZE_PRESETS } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ErrorState, Input, Label, Progress, Select } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { ExportCheckPanel } from "@/components/director/export-check";

export interface ExportFile { name: string; asset_id: string; preset: string; width: number; height: number; mode: string; subject_visible: boolean }
export interface ExportView {
  id: string;
  campaign_id: string | null;
  status: "queued" | "running" | "done" | "failed";
  presets: string[];
  format: string;
  asset_ids: string[];
  files: ExportFile[];
  error: string | null;
  created_at: string;
  options: { campaign_name?: string; fit?: string; file_format?: string };
  download_url: string | null;
  file_name: string | null;
}

export function useExport(id: string | null) {
  return useQuery({
    queryKey: ["export", id],
    queryFn: () => apiFetch<ExportView>(`/api/exports/${id}`),
    enabled: Boolean(id),
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "done" || q.state.data.status === "failed") ? false : 1200),
  });
}

const DEFAULT_PRESETS = ["ig_post", "ig_square", "story", "fb_ig_landscape", "linkedin_post", "x_post", "pinterest_pin", "youtube_thumb"];

/** Export one or more images to many sizes in one ZIP. */
export function ExportDialog({ open, onOpenChange, assetIds, campaignId, defaultName = "export", defaultPresets = DEFAULT_PRESETS }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  assetIds: string[];
  campaignId?: string;
  defaultName?: string;
  defaultPresets?: string[];
}) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [presets, setPresets] = useState<string[]>(defaultPresets);
  const [fileFormat, setFileFormat] = useState<"png" | "jpg" | "webp">("jpg");
  const [fit, setFit] = useState<"smart" | "crop" | "expand">("smart");
  const [name, setName] = useState(defaultName);
  const [logo, setLogo] = useState(false);
  const [logoPos, setLogoPos] = useState("bottom-right");
  const [text, setText] = useState("");
  const [textPos, setTextPos] = useState("bottom");
  const [busy, setBusy] = useState(false);
  const [exportId, setExportId] = useState<string | null>(null);
  const ex = useExport(exportId);

  async function start() {
    if (!presets.length) return toast.error("Choose at least one size");
    setBusy(true);
    try {
      const r = await apiFetch<{ id: string }>("/api/export", {
        method: "POST",
        body: JSON.stringify({
          workspace_id: ws.id, asset_ids: assetIds, presets, format: "zip", file_format: fileFormat, fit,
          campaign_id: campaignId ?? null, campaign_name: name || "export",
          overlay: logo || text.trim() ? { logo, logo_position: logoPos, text: text.trim() || undefined, text_position: textPos } : undefined,
        }),
      });
      setExportId(r.id);
      void qc.invalidateQueries({ queryKey: ["exports", ws.id] });
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) => setPresets((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const total = presets.length * assetIds.length;

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setExportId(null); }}>
      {open && (
        <DialogContent title={`Export ${assetIds.length} image${assetIds.length === 1 ? "" : "s"}`} description="Every size in one ZIP. Smart fit crops around the subject, or extends the background when a crop would cut it off." wide>
          {exportId ? (
            <ExportResult ex={ex.data} error={ex.error} total={total} />
          ) : (
            <div className="grid gap-5">
              <section>
                <div className="mb-2 flex items-center justify-between">
                  <Label>Sizes ({presets.length})</Label>
                  <div className="flex gap-2 text-xs">
                    <button type="button" className="underline" onClick={() => setPresets(SIZE_PRESETS.filter((p) => p.social).map((p) => p.id))}>All social</button>
                    <button type="button" className="underline" onClick={() => setPresets(SIZE_PRESETS.map((p) => p.id))}>Everything</button>
                    <button type="button" className="underline" onClick={() => setPresets([])}>None</button>
                  </div>
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2" data-testid="export-presets">
                  {SIZE_PRESETS.map((p) => (
                    <label key={p.id} className={cn("flex items-center gap-2 rounded-md border px-3 py-2 text-sm", presets.includes(p.id) && "border-primary bg-muted/60")}>
                      <input type="checkbox" checked={presets.includes(p.id)} onChange={() => toggle(p.id)} />
                      <span className="flex-1">{p.label}</span>
                      <span className="tabular-nums text-xs text-muted-foreground">{p.width}×{p.height}</span>
                    </label>
                  ))}
                </div>
              </section>
              <section className="grid gap-3 sm:grid-cols-3">
                <div className="grid gap-1.5"><Label htmlFor="ex-name">Campaign name</Label><Input id="ex-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></div>
                <div className="grid gap-1.5">
                  <Label htmlFor="ex-fit">Fit</Label>
                  <Select id="ex-fit" value={fit} onChange={(e) => setFit(e.target.value as typeof fit)}>
                    <option value="smart">Smart (crop or expand)</option>
                    <option value="crop">Always crop</option>
                    <option value="expand">Always expand</option>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="ex-format">File type</Label>
                  <Select id="ex-format" value={fileFormat} onChange={(e) => setFileFormat(e.target.value as typeof fileFormat)}>
                    <option value="jpg">JPG</option><option value="png">PNG</option><option value="webp">WebP</option>
                  </Select>
                </div>
              </section>
              <section className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={logo} onChange={(e) => setLogo(e.target.checked)} data-testid="overlay-logo" /> Add logo</label>
                  <Select value={logoPos} onChange={(e) => setLogoPos(e.target.value)} disabled={!logo} aria-label="Logo position">
                    <option value="top-left">Top left</option><option value="top-right">Top right</option><option value="bottom-left">Bottom left</option><option value="bottom-right">Bottom right</option>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="ex-text">Headline overlay <span className="font-normal text-muted-foreground">(optional)</span></Label>
                  <div className="flex gap-2">
                    <Input id="ex-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={140} placeholder="e.g. New season, new light" />
                    <Select value={textPos} onChange={(e) => setTextPos(e.target.value)} aria-label="Text position"><option value="top">Top</option><option value="center">Centre</option><option value="bottom">Bottom</option></Select>
                  </div>
                </div>
              </section>
              <ExportCheckPanel
                settings={{ assetIds, presets, fit, overlay: logo || text.trim() ? { logo, logo_position: logoPos, text: text.trim() || undefined, text_position: textPos } : null }}
                onFix={(fix) => {
                  if (fix.fit) setFit(fix.fit);
                  if (fix.text_position) setTextPos(fix.text_position);
                }}
              />
              <p className="text-xs text-muted-foreground">Files are named <code>brand_campaign_atl-id_preset_WxH.ext</code>; the <code>atl-</code> tag lets an ad results import find the image again. With an image provider configured, AI expand costs 1 credit per expanded file (blur-fill when you’re out of credits).</p>
              <div className="flex justify-end"><Button onClick={start} loading={busy} data-testid="start-export"><Download /> Export {total} file{total === 1 ? "" : "s"}</Button></div>
            </div>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}

export function ExportResult({ ex, error, total }: { ex: ExportView | undefined; error: unknown; total: number }) {
  if (error) return <ErrorState error={error} />;
  if (!ex || ex.status === "queued" || ex.status === "running") {
    return (
      <div className="grid gap-3 py-6 text-center text-sm" data-testid="export-progress">
        <p>{ex?.status === "running" ? "Resizing, cropping and expanding…" : "Queued…"}</p>
        <Progress value={ex?.status === "running" ? 60 : 15} />
        <p className="text-xs text-muted-foreground">{total} files</p>
      </div>
    );
  }
  if (ex.status === "failed") return <ErrorState title="Export failed" error={ex.error ?? undefined} />;
  const visible = ex.files.filter((f) => f.subject_visible).length;
  return (
    <div className="grid gap-4" data-testid="export-done">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm"><strong>{ex.files.length}</strong> files · subject fully visible in <strong>{visible}/{ex.files.length}</strong></p>
        {ex.download_url && <Button asChild data-testid="download-export"><a href={ex.download_url} download={ex.file_name ?? undefined}><Download /> Download {ex.file_name}</a></Button>}
      </div>
      <ul className="grid max-h-72 gap-1 overflow-y-auto text-xs" data-testid="export-files">
        {ex.files.map((f) => (
          <li key={f.name} className="flex items-center justify-between gap-2 rounded px-2 py-1 odd:bg-muted/50">
            <span className="truncate font-mono">{f.name}</span>
            <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
              {f.width}×{f.height} · {f.mode}
              {f.subject_visible ? <CheckCircle2 className="size-3.5 text-success" aria-label="Subject visible" /> : <AlertTriangle className="size-3.5 text-warning" aria-label="Subject may be cut" />}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
