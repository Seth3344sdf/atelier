"use client";
/** The board's own menu: who can see it, share a view link, export, duplicate, archive, bin. */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, Copy, Download, FileArchive, Link2, Lock, MoreHorizontal, Trash2, Users } from "lucide-react";
import { apiFetch } from "@/lib/utils";
import { toast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useWorkspace } from "@/components/shell/workspace-context";

export interface MenuBoard { id: string; name: string; visibility: "workspace" | "private"; created_by: string | null; archived_at: string | null }

/** Download a board export; the server says how many images were held back. */
export async function downloadExport(boardId: string, format: "png" | "zip") {
  const res = await fetch(`/api/boards/${boardId}/export?format=${format}`);
  if (!res.ok) {
    const j = (await res.json().catch(() => null)) as { error?: { message?: string } | string; message?: string } | null;
    throw new Error((typeof j?.error === "object" ? j.error?.message : j?.error) ?? j?.message ?? "The export failed. Try again.");
  }
  const left = Number(res.headers.get("X-Atelier-Left-Out") ?? 0);
  const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `board.${format}`;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return left;
}

export function ShareBoardDialog({ open, onOpenChange, boardId }: { open: boolean; onOpenChange: (o: boolean) => void; boardId: string }) {
  const ws = useWorkspace();
  const [passcode, setPasscode] = useState("");
  const [comments, setComments] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ id: string; url: string; expires_at: string; shared: number; left_out: number; not_included: number } | null>(null);
  useEffect(() => { if (!open) { setLink(null); setError(null); setPasscode(""); } }, [open]);
  async function create() {
    setBusy(true);
    setError(null);
    try {
      setLink(await apiFetch(`/api/boards/${boardId}/share`, { method: "POST", body: JSON.stringify({ allow_comments: comments, ...(passcode.trim() ? { passcode: passcode.trim() } : {}) }) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The link could not be made.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Share this board to view" description="Anyone with the link sees the board's images as they are now. It is not listed anywhere and you can switch it off.">
        {link ? (
          <div className="grid gap-3 text-sm" data-testid="share-result">
            <div className="flex gap-2">
              <Input readOnly value={link.url} aria-label="Share link" data-testid="share-url" onFocus={(e) => e.currentTarget.select()} />
              <Button variant="outline" onClick={() => void navigator.clipboard.writeText(link.url).then(() => toast.success("Link copied"), () => toast.info("Select the link and copy it"))}>Copy</Button>
            </div>
            <p className="text-muted-foreground" data-testid="share-summary">
              {link.shared} image{link.shared === 1 ? "" : "s"} shared, until {new Date(link.expires_at).toLocaleDateString(undefined, { day: "numeric", month: "long" })}.
              {link.left_out > 0 && ` ${link.left_out} left out: saved web images and hotlinked stock stay inside the workspace.`}
              {link.not_included > 0 && ` ${link.not_included} more did not fit (a link holds 60 images).`}
            </p>
            <a className="text-[13px] underline underline-offset-2" href={`/w/${ws.slug}/approvals/${link.id}`}>Manage or switch off this link</a>
          </div>
        ) : (
          <div className="grid gap-3 text-sm">
            <p className="text-muted-foreground">Images your brand owns, generated images and open-licence images are shared. Saved web images and hotlinked stock are always left out.</p>
            <label className="grid gap-1"><span className="text-[13px]">Passcode (optional, 4 characters or more)</span>
              <Input value={passcode} onChange={(e) => setPasscode(e.target.value)} placeholder="No passcode" data-testid="share-passcode" autoComplete="off" /></label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={comments} onChange={(e) => setComments(e.target.checked)} /> Let viewers leave comments</label>
            {error && <p className="rounded border border-danger/40 px-3 py-2 text-danger" role="alert" data-testid="share-error">{error}</p>}
            <div className="flex justify-end"><Button onClick={() => void create()} loading={busy} disabled={passcode.trim().length > 0 && passcode.trim().length < 4} data-testid="share-create"><Link2 /> Create link</Button></div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function BoardMenu({ board, readonly, onChanged }: { board: MenuBoard; readonly: boolean; onChanged: (patch: { visibility?: "workspace" | "private"; archived_at?: string | null }) => void }) {
  const ws = useWorkspace();
  const router = useRouter();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [share, setShare] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open]);
  const mine = board.created_by === ws.userId;

  async function run(name: string, fn: () => Promise<void>) {
    setBusy(name);
    try {
      await fn();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
      setOpen(false);
    }
  }
  const patch = (body: Record<string, unknown>) => apiFetch(`/api/boards/${board.id}`, { method: "PATCH", body: JSON.stringify(body) });
  const exportAs = (format: "png" | "zip") => run(format, async () => {
    const left = await downloadExport(board.id, format);
    toast.success(format === "png"
      ? left ? `Exported. ${left} image${left === 1 ? " is" : "s are"} shown as a blank tile: saved web images and hotlinked stock do not leave the workspace.` : "Exported as a PNG"
      : left ? `Exported. ${left} image${left === 1 ? " was" : "s were"} left out: saved web images and hotlinked stock do not leave the workspace.` : "Exported with a credits file");
  });
  const item = "flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] hover:bg-ink/[0.07] disabled:opacity-45 [&_svg]:size-4 [&_svg]:text-muted-foreground";

  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label="Board menu" data-testid="board-menu"
        className="grid size-8 place-items-center rounded-md border border-border text-muted-foreground transition-colors hover:text-ink"><MoreHorizontal className="size-4" /></button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-[500] mt-1 w-64 overflow-hidden rounded-lg border bg-white py-1 shadow-float" data-testid="board-menu-list">
          {!readonly && <button role="menuitem" type="button" className={item} onClick={() => { setOpen(false); setShare(true); }} data-testid="menu-share"><Link2 /> Share a view link…</button>}
          <button role="menuitem" type="button" className={item} disabled={busy !== null} onClick={() => void exportAs("png")} data-testid="menu-export-png"><Download /> {busy === "png" ? "Exporting…" : "Export as PNG"}</button>
          <button role="menuitem" type="button" className={item} disabled={busy !== null} onClick={() => void exportAs("zip")} data-testid="menu-export-zip"><FileArchive /> {busy === "zip" ? "Exporting…" : "Export images (ZIP)"}</button>
          {!readonly && (
            <>
              <div className="my-1 border-t" />
              <button role="menuitem" type="button" className={item} disabled={!mine || busy !== null} data-testid="menu-visibility"
                title={mine ? undefined : "Only the person who made this board can change who sees it"}
                onClick={() => void run("vis", async () => {
                  const next = board.visibility === "private" ? "workspace" : "private";
                  await patch({ visibility: next });
                  toast.success(next === "private" ? "Only you can see this board now" : "Everyone in the workspace can see this board now");
                  onChanged({ visibility: next });
                })}>
                {board.visibility === "private" ? <><Users /> Show to the workspace</> : <><Lock /> Make private (only me)</>}
              </button>
              <button role="menuitem" type="button" className={item} disabled={busy !== null} data-testid="menu-duplicate" onClick={() => void run("dup", async () => {
                const r = await apiFetch<{ id: string }>(`/api/boards/${board.id}/duplicate`, { method: "POST" });
                toast.success("Duplicated");
                router.push(`/w/${ws.slug}/boards/${r.id}`);
              })}><Copy /> Duplicate</button>
              <button role="menuitem" type="button" className={item} disabled={busy !== null} data-testid="menu-archive" onClick={() => void run("arch", async () => {
                await patch({ archived: !board.archived_at });
                toast.success(board.archived_at ? "Back in Boards" : "Archived. Find it under Boards → Archived.");
                void qc.invalidateQueries({ queryKey: ["boards", ws.id] });
                if (!board.archived_at) router.push(`/w/${ws.slug}/boards`);
                else onChanged({ archived_at: null });
              })}><Archive /> {board.archived_at ? "Unarchive" : "Archive"}</button>
              <button role="menuitem" type="button" className={item} disabled={busy !== null} data-testid="menu-delete" onClick={() => void run("del", async () => {
                await apiFetch(`/api/boards/${board.id}`, { method: "DELETE" });
                toast.success("Moved to the bin. Restore it from Boards → Bin.");
                void qc.invalidateQueries({ queryKey: ["boards", ws.id] });
                router.push(`/w/${ws.slug}/boards`);
              })}><Trash2 /> Move to bin</button>
            </>
          )}
        </div>
      )}
      <ShareBoardDialog open={share} onOpenChange={setShare} boardId={board.id} />
    </div>
  );
}
