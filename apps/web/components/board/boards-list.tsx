"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CoverMosaic } from "@/components/ui/cover-mosaic";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, Folder as FolderIcon, FolderPlus, LayoutGrid, Lock, MessageSquare, MoreHorizontal, Plus, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, ErrorState, Input, PageHeader, Skeleton } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn, formatDate } from "@/lib/utils";
import { canEdit, useWorkspace } from "@/components/shell/workspace-context";
import { TemplateGallery } from "./template-gallery";

interface BoardCard {
  id: string;
  name: string;
  description: string | null;
  description_source: "claude" | "local" | "manual" | null;
  is_moodboard: boolean;
  exclude_from_taste: boolean;
  updated_at: string;
  item_count: number;
  cover_urls: string[];
  visibility: "workspace" | "private";
  folder_id: string | null;
  archived_at: string | null;
  deleted_at: string | null;
  favourite: boolean;
  comment_count: number;
}
interface Folder { id: string; parent_id: string | null; name: string }
type Scope = "active" | "archived" | "bin";
const SCOPES: { id: Scope; label: string }[] = [{ id: "active", label: "Boards" }, { id: "archived", label: "Archived" }, { id: "bin", label: "Bin" }];

/** A folder and its ancestors, outermost first. */
export function folderPath(folders: Folder[], id: string | null): Folder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path: Folder[] = [];
  for (let cur = id ? byId.get(id) : undefined, n = 0; cur && n < 10; cur = cur.parent_id ? byId.get(cur.parent_id) : undefined, n++) path.unshift(cur);
  return path;
}

function CardMenu({ children, label }: { children: (close: () => void) => React.ReactNode; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen((o) => !o)} data-testid="card-menu"
        className="grid size-7 place-items-center rounded text-muted-foreground hover:bg-ink/[0.08] hover:text-ink"><MoreHorizontal className="size-4" /></button>
      {open && <div role="menu" className="absolute bottom-full right-0 z-30 mb-1 w-52 overflow-hidden rounded-lg border bg-white py-1 shadow-float">{children(() => setOpen(false))}</div>}
    </div>
  );
}
const menuItem = "block w-full px-3 py-1.5 text-left text-[13px] hover:bg-ink/[0.07] disabled:opacity-45";

export function BoardsList() {
  const ws = useWorkspace();
  const router = useRouter();
  const params = useSearchParams();
  const scope: Scope = params.get("show") === "archived" ? "archived" : params.get("show") === "bin" ? "bin" : "active";
  const folderId = scope === "active" ? params.get("folder") : null;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [moodboard, setMoodboard] = useState(true);
  const [onlyMe, setOnlyMe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [folderDialog, setFolderDialog] = useState<{ mode: "new" } | { mode: "rename"; folder: Folder } | null>(null);
  const [folderName, setFolderName] = useState("");
  const [moving, setMoving] = useState<BoardCard | null>(null);
  const qc = useQueryClient();
  const editor = canEdit(ws);
  const q = useQuery({ queryKey: ["boards", ws.id, scope], queryFn: () => apiFetch<{ boards: BoardCard[]; folders: Folder[] }>(`/api/boards?workspace_id=${ws.id}&scope=${scope}`) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["boards", ws.id] });
  const go = (next: { show?: Scope; folder?: string | null }) => {
    const sp = new URLSearchParams();
    if (next.show && next.show !== "active") sp.set("show", next.show);
    if (next.folder) sp.set("folder", next.folder);
    router.push(`/w/${ws.slug}/boards${sp.size ? `?${sp}` : ""}`);
  };

  async function create(templateId?: string, templateName?: string) {
    setBusy(true);
    try {
      const r = await apiFetch<{ id: string; copied?: number; skipped?: number }>("/api/boards", { method: "POST", body: JSON.stringify({
        workspace_id: ws.id, name: (templateId ? templateName : name.trim()) || "Untitled board", is_moodboard: templateId ? true : moodboard, template_id: templateId,
        ...(templateId ? {} : { folder_id: folderId, visibility: onlyMe ? "private" : "workspace" }),
      }) });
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
      void refresh();
      void qc.invalidateQueries({ queryKey: ["taste", ws.id] });
    } catch (e) {
      toast.error(e);
    }
  }
  async function act(fn: () => Promise<unknown>, done?: string) {
    try {
      await fn();
      if (done) toast.success(done);
      void refresh();
    } catch (e) {
      toast.error(e);
    }
  }
  const patch = (id: string, body: Record<string, unknown>) => apiFetch(`/api/boards/${id}`, { method: "PATCH", body: JSON.stringify(body) });
  async function saveFolder() {
    const n = folderName.trim();
    if (!n || !folderDialog) return;
    await act(() => folderDialog.mode === "new"
      ? apiFetch("/api/boards/folders", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, name: n, parent_id: folderId }) })
      : apiFetch("/api/boards/folders", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, id: folderDialog.folder.id, name: n }) }));
    setFolderDialog(null);
    setFolderName("");
  }

  const folders = q.data?.folders ?? [];
  const path = folderPath(folders, folderId);
  const here = folders.filter((f) => (f.parent_id ?? null) === (folderId ?? null));
  const all = q.data?.boards ?? [];
  const boards = (scope === "active" ? all.filter((b) => (b.folder_id ?? null) === (folderId ?? null)) : all)
    .slice().sort((a, b) => Number(b.favourite) - Number(a.favourite));
  const countIn = (f: Folder): number => all.filter((b) => b.folder_id === f.id).length + folders.filter((x) => x.parent_id === f.id).reduce((n, x) => n + countIn(x), 0);
  const emptyHere = boards.length === 0 && (scope !== "active" || here.length === 0);

  return (
    <div className="p-4 sm:p-8">
      <PageHeader
        title="Boards"
        description="Arrange references, notes and colour into moodboards — then turn them into campaigns."
        actions={editor && scope === "active" && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => { setFolderName(""); setFolderDialog({ mode: "new" }); }} data-testid="new-folder"><FolderPlus /> New folder</Button>
            <Button onClick={() => setOpen(true)} data-testid="new-board"><Plus /> New board</Button>
          </div>
        )}
      />
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <nav className="flex min-w-0 flex-wrap items-center gap-1 text-sm" aria-label="Folders" data-testid="folder-path">
          {scope === "active" && (
            <>
              <button type="button" onClick={() => go({})} className={cn("rounded px-1.5 py-0.5 hover:bg-ink/[0.07]", path.length ? "text-muted-foreground" : "text-ink")}>All boards</button>
              {path.map((f, i) => (
                <span key={f.id} className="flex items-center gap-1">
                  <ChevronRight className="size-3.5 text-muted-foreground" />
                  <button type="button" onClick={() => go({ folder: f.id })} className={cn("rounded px-1.5 py-0.5 hover:bg-ink/[0.07]", i === path.length - 1 ? "text-ink" : "text-muted-foreground")}>{f.name}</button>
                </span>
              ))}
            </>
          )}
        </nav>
        <div className="flex rounded-md border border-border p-0.5 text-xs" role="tablist" aria-label="Which boards">
          {SCOPES.map((s) => (
            <button key={s.id} type="button" role="tab" aria-selected={scope === s.id} onClick={() => go({ show: s.id })} data-testid={`boards-scope-${s.id}`}
              className={cn("rounded px-2.5 py-1 transition-colors", scope === s.id ? "bg-ink/[0.1] text-ink" : "text-muted-foreground hover:text-ink")}>{s.label}</button>
          ))}
        </div>
      </div>

      {q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-56" />)}</div>
      ) : (
        <>
          {scope === "active" && here.length > 0 && (
            <div className="mb-5 flex flex-wrap gap-2" data-testid="folder-list">
              {here.map((f) => (
                <div key={f.id} className="group flex items-center rounded-md border border-border pr-1 transition-colors hover:border-ink/30" data-testid="folder">
                  <button type="button" onClick={() => go({ folder: f.id })} className="flex items-center gap-2 px-3 py-2 text-sm">
                    <FolderIcon className="size-4 text-muted-foreground" /> {f.name} <span className="text-xs text-muted-foreground">{countIn(f)}</span>
                  </button>
                  {editor && (
                    <CardMenu label={`Folder ${f.name}`}>{(close) => (
                      <>
                        <button role="menuitem" type="button" className={menuItem} onClick={() => { close(); setFolderName(f.name); setFolderDialog({ mode: "rename", folder: f }); }}>Rename</button>
                        <button role="menuitem" type="button" className={menuItem} data-testid="folder-delete" onClick={() => { close(); if (window.confirm(`Delete the folder “${f.name}”? Its boards are kept and move to All boards.`)) void act(() => apiFetch(`/api/boards/folders?workspace_id=${ws.id}&id=${f.id}`, { method: "DELETE" }), "Folder deleted. Its boards are in All boards."); }}>Delete folder</button>
                      </>
                    )}</CardMenu>
                  )}
                </div>
              ))}
            </div>
          )}
          {emptyHere ? (
            scope === "active" && !folderId ? (
              <EmptyState icon={<LayoutGrid className="size-8" />} title="No boards yet" description="Create a moodboard and drag images in from your library, or start from a template." action={editor && <Button onClick={() => setOpen(true)}><Plus /> New board</Button>} />
            ) : (
              <EmptyState icon={<LayoutGrid className="size-8" />}
                title={scope === "archived" ? "Nothing archived" : scope === "bin" ? "The bin is empty" : "This folder is empty"}
                description={scope === "archived" ? "Archive a board from its menu to tidy it away without deleting it." : scope === "bin" ? "Boards you move to the bin wait here until you restore them or delete them for good." : "Create a board here, or move one in from its menu."} />
            )
          ) : (
            <div className="grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {boards.map((b) => {
                const cardBody = (
                  <>
                    <div className="overflow-hidden rounded-md"><CoverMosaic urls={b.cover_urls} /></div>
                    <div className="pt-3">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="truncate font-serif text-[22px] leading-tight">{b.name}</h3>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {b.visibility === "private" && <span className="flex items-center gap-1 text-[11px] text-muted-foreground" data-testid="board-private" title="Only you can see this board"><Lock className="size-3" /> Only me</span>}
                          {b.is_moodboard && <Badge tone="accent">moodboard</Badge>}
                        </span>
                      </div>
                      {b.description && (
                        <p className="mt-1 line-clamp-3 text-[13px] leading-relaxed text-muted-foreground" data-testid="board-description">
                          {b.description}{b.description_source === "local" && <span className="ml-1 whitespace-nowrap text-[11px] uppercase tracking-wide opacity-70">· basic, no AI</span>}
                        </p>
                      )}
                      <p className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
                        <span>{b.item_count} image{b.item_count === 1 ? "" : "s"} · edited {formatDate(b.updated_at)}</span>
                        {b.comment_count > 0 && <span className="flex items-center gap-1" title={`${b.comment_count} open comment${b.comment_count === 1 ? "" : "s"}`}><MessageSquare className="size-3" /> {b.comment_count}</span>}
                      </p>
                    </div>
                  </>
                );
                return (
                  <div key={b.id} className="group" data-testid="board-card" data-board={b.id}>
                    {scope === "bin" ? <div className="opacity-70">{cardBody}</div> : <Link href={`/w/${ws.slug}/boards/${b.id}`} className="block rounded-md outline-offset-4">{cardBody}</Link>}
                    <div className="mt-2 flex items-center justify-between gap-2 text-xs">
                      {scope === "bin" ? (
                        editor ? (
                          <span className="flex gap-3">
                            <button type="button" className="underline underline-offset-2 hover:text-ink" data-testid="board-restore" onClick={() => void act(() => patch(b.id, { restore: true }), `“${b.name}” is back in Boards`)}>Restore</button>
                            <button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-danger" data-testid="board-delete-forever"
                              onClick={() => { if (window.confirm(`Delete “${b.name}” for good? This cannot be undone. Its images stay in your library.`)) void act(() => apiFetch(`/api/boards/${b.id}?permanent=1`, { method: "DELETE" }), "Deleted for good"); }}>Delete for good</button>
                          </span>
                        ) : <span className="text-muted-foreground">In the bin</span>
                      ) : (
                        <>
                          <span className="flex items-center gap-2">
                            <button type="button" aria-pressed={b.favourite} aria-label={b.favourite ? `Remove ${b.name} from favourites` : `Add ${b.name} to favourites`} data-testid="board-favourite"
                              onClick={() => void act(() => apiFetch(`/api/boards/${b.id}/favourite`, { method: "PUT", body: JSON.stringify({ on: !b.favourite }) }))}
                              className={cn("grid size-7 place-items-center rounded transition-colors hover:bg-ink/[0.08]", b.favourite ? "text-accent" : "text-muted-foreground")}>
                              <Star className="size-4" fill={b.favourite ? "currentColor" : "none"} />
                            </button>
                            {b.exclude_from_taste
                              ? <span className="text-warning" data-testid="board-excluded">Excluded from taste</span>
                              : <span className="text-muted-foreground">Feeds taste learning</span>}
                            {editor && (
                              <button type="button" role="switch" aria-checked={!b.exclude_from_taste} aria-label={`Learn taste from ${b.name}`}
                                title={b.exclude_from_taste ? "Images that sit only on this board do not feed your taste profile. Click to include them." : "Click to keep this board's images out of taste learning."}
                                onClick={() => void setExcluded(b, !b.exclude_from_taste)} data-testid="board-taste-switch"
                                className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${b.exclude_from_taste ? "bg-ink/20" : "bg-signal"}`}>
                                <span className={`absolute top-0.5 size-3 rounded-full bg-background transition-all ${b.exclude_from_taste ? "left-0.5" : "left-3.5"}`} />
                              </button>
                            )}
                          </span>
                          {editor && (
                            <CardMenu label={`More for ${b.name}`}>{(close) => (
                              <>
                                <button role="menuitem" type="button" className={menuItem} data-testid="card-duplicate" onClick={() => { close(); void act(() => apiFetch(`/api/boards/${b.id}/duplicate`, { method: "POST" }), "Duplicated"); }}>Duplicate</button>
                                {scope === "active" && <button role="menuitem" type="button" className={menuItem} data-testid="card-move" onClick={() => { close(); setMoving(b); }}>Move to folder…</button>}
                                <button role="menuitem" type="button" className={menuItem} data-testid="card-archive" onClick={() => { close(); void act(() => patch(b.id, { archived: scope !== "archived" }), scope === "archived" ? "Back in Boards" : "Archived"); }}>{scope === "archived" ? "Unarchive" : "Archive"}</button>
                                <button role="menuitem" type="button" className={menuItem} data-testid="card-bin" onClick={() => { close(); void act(() => apiFetch(`/api/boards/${b.id}`, { method: "DELETE" }), "Moved to the bin"); }}>Move to bin</button>
                              </>
                            )}</CardMenu>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
      {scope === "active" && !folderId && <TemplateGallery onUse={(id, n) => void create(id, n)} disabled={!editor || busy} />}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="New board" description={path.length ? `In ${path.map((p) => p.name).join(" / ")}` : undefined}>
          <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Summer launch moodboard" aria-label="Board name" />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={moodboard} onChange={(e) => setMoodboard(e.target.checked)} /> Moodboard (enables “Make campaign”)</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyMe} onChange={(e) => setOnlyMe(e.target.checked)} data-testid="new-board-private" /> Only me (hidden from the rest of the workspace)</label>
            <div className="flex justify-end"><Button type="submit" loading={busy}>Create</Button></div>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={folderDialog !== null} onOpenChange={(o) => { if (!o) setFolderDialog(null); }}>
        <DialogContent title={folderDialog?.mode === "rename" ? "Rename folder" : "New folder"} description={folderDialog?.mode === "new" && path.length ? `Inside ${path.map((p) => p.name).join(" / ")}` : undefined}>
          <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void saveFolder(); }}>
            <Input autoFocus value={folderName} onChange={(e) => setFolderName(e.target.value)} placeholder="Client work" aria-label="Folder name" maxLength={80} data-testid="folder-name" />
            <div className="flex justify-end"><Button type="submit" disabled={!folderName.trim()} data-testid="folder-save">Save</Button></div>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={moving !== null} onOpenChange={(o) => { if (!o) setMoving(null); }}>
        <DialogContent title={`Move “${moving?.name ?? ""}”`} description="Choose a folder.">
          <ul className="grid max-h-72 gap-1 overflow-y-auto text-sm" data-testid="move-list">
            {[{ id: null as string | null, label: "All boards (no folder)" }, ...folders.map((f) => ({ id: f.id as string | null, label: folderPath(folders, f.id).map((p) => p.name).join(" / ") })).sort((a, b) => a.label.localeCompare(b.label))].map((o) => (
              <li key={o.id ?? "root"}>
                <button type="button" disabled={(moving?.folder_id ?? null) === o.id} className="w-full rounded px-3 py-2 text-left hover:bg-ink/[0.07] disabled:opacity-45" data-testid="move-target"
                  onClick={() => { const m = moving!; setMoving(null); void act(() => patch(m.id, { folder_id: o.id }), `Moved to ${o.label}`); }}>
                  {o.label}{(moving?.folder_id ?? null) === o.id ? " · here now" : ""}
                </button>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}
