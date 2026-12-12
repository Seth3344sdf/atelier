"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { UploadCloud } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress, Select } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { useWorkspace } from "@/components/shell/workspace-context";

export type UploadKind = "inspiration" | "past_work" | "product" | "logo";

export interface UploadResult {
  name: string;
  id?: string;
  duplicate?: boolean;
  error?: string;
}

/** Upload in batches of 8 so progress is visible and requests stay small. */
export async function uploadFiles(opts: { workspaceId: string; files: File[]; kind: UploadKind; allowTraining: boolean; boardId?: string; onProgress?: (done: number) => void }): Promise<UploadResult[]> {
  const results: UploadResult[] = [];
  for (let i = 0; i < opts.files.length; i += 8) {
    const fd = new FormData();
    fd.set("workspace_id", opts.workspaceId);
    fd.set("kind", opts.kind);
    fd.set("allow_ai_training", String(opts.allowTraining));
    if (opts.boardId) fd.set("board_id", opts.boardId);
    for (const f of opts.files.slice(i, i + 8)) fd.append("files", f);
    const res = await fetch("/api/upload", { method: "POST", body: fd });
    const body = (await res.json()) as { results?: UploadResult[]; message?: string };
    if (!res.ok) throw new Error(body.message ?? "Upload failed");
    results.push(...(body.results ?? []));
    opts.onProgress?.(Math.min(opts.files.length, i + 8));
  }
  return results;
}

export function Dropzone({ onFiles, accept = "image/jpeg,image/png,image/webp,image/gif,image/avif,video/mp4,video/webm,audio/mpeg,audio/wav,.mp4,.webm,.mp3,.wav", label = "Drop images here or click to choose", testId }: { onFiles: (f: File[]) => void; accept?: string; label?: string; testId?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); onFiles([...e.dataTransfer.files]); }}
      onClick={() => input.current?.click()}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && input.current?.click()}
      className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-8 text-center text-sm ${over ? "border-accent bg-accent/5" : "bg-muted/40"}`}
    >
      <UploadCloud className="mb-2 size-6 text-muted-foreground" />
      {label}
      <input ref={input} type="file" multiple accept={accept} className="hidden" data-testid={testId} onChange={(e) => e.target.files && onFiles([...e.target.files])} />
    </div>
  );
}

export function UploadDialog({ open, onOpenChange, boardId, initialKind = "inspiration" }: { open: boolean; onOpenChange: (o: boolean) => void; boardId?: string; initialKind?: UploadKind }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [kind, setKind] = useState<UploadKind>(initialKind);
  const [allowTraining, setAllowTraining] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  async function onFiles(files: File[]) {
    if (files.length === 0) return;
    setProgress({ done: 0, total: files.length });
    try {
      const results = await uploadFiles({ workspaceId: ws.id, files, kind, allowTraining, boardId, onProgress: (done) => setProgress({ done, total: files.length }) });
      const ok = results.filter((r) => r.id && !r.duplicate).length;
      const dup = results.filter((r) => r.duplicate).length;
      const failed = results.filter((r) => r.error);
      toast.success(`${ok} uploaded${dup ? `, ${dup} already in library` : ""}`);
      if (failed.length) toast.error(`${failed.length} failed: ${failed[0]!.error}`);
      void qc.invalidateQueries({ queryKey: ["assets", ws.id] });
      onOpenChange(false);
    } catch (e) {
      toast.error(e);
    } finally {
      setProgress(null);
    }
  }

  const owned = kind !== "inspiration";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Upload images" description="JPEG, PNG, WebP, GIF or AVIF, up to 20MB each.">
        <div className="grid gap-4">
          <label className="grid gap-1 text-sm">
            What are these?
            <Select value={kind} onChange={(e) => setKind(e.target.value as UploadKind)} aria-label="Upload kind">
              <option value="inspiration">Inspiration (not ours)</option>
              <option value="past_work">Our past posts / ads</option>
              <option value="product">Our product photos</option>
              <option value="logo">Our logo</option>
            </Select>
          </label>
          {owned && (
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={allowTraining} onChange={(e) => setAllowTraining(e.target.checked)} className="mt-1" />
              <span>Allow AI training on these (we own them). Off by default; only ever used for this brand’s own models.</span>
            </label>
          )}
          {progress ? (
            <div className="grid gap-2 text-sm">
              <Progress value={(progress.done / progress.total) * 100} />
              Uploading {progress.done}/{progress.total}…
            </div>
          ) : (
            <Dropzone onFiles={onFiles} testId="upload-input" />
          )}
          <p className="text-xs text-muted-foreground">Images up to 20MB. Clips and sound too (MP4, WebM, GIF, MP3, WAV, up to 60MB and 10 minutes): they play in the library and on boards, and are not used for taste yet.</p>
          <div className="flex justify-end"><Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
