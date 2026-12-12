"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CoverMosaic } from "@/components/ui/cover-mosaic";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LayoutGrid, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, ErrorState, Input, PageHeader, Skeleton } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { TemplateGallery } from "./template-gallery";

interface BoardCard {
  id: string;
  name: string;
  description: string | null;
  is_moodboard: boolean;
  exclude_from_taste: boolean;
  updated_at: string;
  item_count: number;
  cover_urls: string[];
}

export function BoardsList() {
  const ws = useWorkspace();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [moodboard, setMoodboard] = useState(true);
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["boards", ws.id], queryFn: () => apiFetch<{ boards: BoardCard[] }>(`/api/boards?workspace_id=${ws.id}`) });

  async function create(templateId?: string, templateName?: string) {
    setBusy(true);
    try {
      const r = await apiFetch<{ id: string; copied?: number; skipped?: number }>("/api/boards", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, name: (templateId ? templateName : name.trim()) || "Untitled board", is_moodboard: templateId ? true : moodboard, template_id: templateId }) });
      if (templateId) toast.success(`Template copied${r.copied ? ` with ${r.copied} image${r.copied === 1 ? "" : "s"}` : ""}${r.skipped ? ` (${r.skipped} couldn't be copied)` : ""}`);
      router.push(`/w/${ws.slug}/boards/${r.id}`);
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  }

  /** Keep a board's images out of taste learning (or let them back in). */
  async function setExcluded(board: BoardCard, exclude: boolean) {
    try {
      await apiFetch("/api/taste/boards", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, board_id: board.id, exclude_from_taste: exclude }) });
      toast.success(exclude ? `“${board.name}” no longer feeds your taste profile` : `“${board.name}” feeds your taste profile again`);
      void qc.invalidateQueries({ queryKey: ["boards", ws.id] });
      void qc.invalidateQueries({ queryKey: ["taste", ws.id] });
    } catch (e) {
      toast.error(e);
    }
  }

  return (
    <div className="p-8">
      <PageHeader
        title="Boards"
        description="Arrange references, notes and colour into moodboards — then turn them into campaigns."
        actions={canEdit(ws) && <Button onClick={() => setOpen(true)} data-testid="new-board"><Plus /> New board</Button>}
      />
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-56" />)}</div>
      ) : q.data!.boards.length === 0 ? (
        <EmptyState icon={<LayoutGrid className="size-8" />} title="No boards yet" description="Create a moodboard and drag images in from your library, or start from a template." action={canEdit(ws) && <Button onClick={() => setOpen(true)}><Plus /> New board</Button>} />
      ) : (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {q.data!.boards.map((b) => (
            <div key={b.id} className="group overflow-hidden rounded-lg border bg-white shadow-soft transition hover:-translate-y-0.5 hover:shadow-float" data-testid="board-card">
              <Link href={`/w/${ws.slug}/boards/${b.id}`} className="block">
                <CoverMosaic urls={b.cover_urls} />
                <div className="p-3 pb-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="truncate font-medium">{b.name}</h3>
                    {b.is_moodboard && <Badge tone="accent">moodboard</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground">{b.item_count} images · edited {formatDate(b.updated_at)}</p>
                </div>
              </Link>
              <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs">
                {b.exclude_from_taste
                  ? <span className="text-warning" data-testid="board-excluded">Excluded from taste</span>
                  : <span className="text-muted-foreground">Feeds taste learning</span>}
                {canEdit(ws) && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={!b.exclude_from_taste}
                    aria-label={`Learn taste from ${b.name}`}
                    title={b.exclude_from_taste ? "Images that sit only on this board do not feed your taste profile. Click to include them." : "Click to keep this board's images out of taste learning."}
                    onClick={() => void setExcluded(b, !b.exclude_from_taste)}
                    data-testid="board-taste-switch"
                    className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${b.exclude_from_taste ? "bg-ink/20" : "bg-signal"}`}
                  >
                    <span className={`absolute top-0.5 size-3 rounded-full bg-background transition-all ${b.exclude_from_taste ? "left-0.5" : "left-3.5"}`} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <TemplateGallery onUse={(id, n) => void create(id, n)} disabled={!canEdit(ws) || busy} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="New board">
          <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Summer launch moodboard" aria-label="Board name" />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={moodboard} onChange={(e) => setMoodboard(e.target.checked)} /> Moodboard (enables “Make campaign”)</label>
            <div className="flex justify-end"><Button type="submit" loading={busy}>Create</Button></div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
