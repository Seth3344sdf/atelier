"use client";
/** Comments on the board or on one image: threads, replies, resolve, @mentions of members. */
import { useMemo, useRef, useState } from "react";
import { Check, CornerDownRight, RotateCcw, Trash2, X } from "lucide-react";
import { apiFetch, cn } from "@/lib/utils";
import { toast } from "@/components/ui/toast";
import { Spinner } from "@/components/ui/primitives";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { useBoardAssets } from "./asset-store";
import type { BoardComment, Social } from "./board-social";

const when = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

/** Comment text with the mentioned members' names set off. */
function Body({ c, members, me }: { c: BoardComment; members: Social["members"]; me: string }) {
  const names = members.filter((m) => c.mentions.includes(m.user_id)).sort((a, b) => b.name.length - a.name.length);
  if (!names.length) return <>{c.body}</>;
  const re = new RegExp(`(${names.map((n) => `@${n.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).join("|")})`, "gi");
  return <>{c.body.split(re).map((part, i) => {
    const m = names.find((n) => `@${n.name}`.toLowerCase() === part.toLowerCase());
    return m ? <span key={i} className={cn("rounded px-0.5", m.user_id === me ? "bg-accent/25 text-accent" : "bg-ink/[0.09]")}>{part}</span> : <span key={i}>{part}</span>;
  })}</>;
}

function Composer({ members, placeholder, onSend, testId, autoFocus }: { members: Social["members"]; placeholder: string; onSend: (body: string) => Promise<void>; testId: string; autoFocus?: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  // "@" followed by letters at the end of the text opens the member list.
  const query = /(^|\s)@([\w .-]{0,30})$/.exec(text)?.[2]?.toLowerCase();
  const options = query === undefined ? [] : members.filter((m) => m.name.toLowerCase().startsWith(query)).slice(0, 5);
  async function send() {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      await onSend(body);
      setText("");
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="relative">
      {options.length > 0 && (
        <ul className="absolute bottom-full left-0 z-10 mb-1 w-full overflow-hidden rounded-md border bg-white shadow-float" role="listbox" aria-label="Mention a member" data-testid="mention-list">
          {options.map((m) => (
            <li key={m.user_id}>
              <button type="button" role="option" aria-selected={false} className="block w-full px-3 py-1.5 text-left text-[13px] hover:bg-ink/[0.07]"
                onClick={() => { setText((t) => t.replace(/@([\w .-]{0,30})$/, `@${m.name} `)); ref.current?.focus(); }}>
                {m.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="rounded-lg border bg-background focus-within:border-ink/40">
        <textarea ref={ref} value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={2000} placeholder={placeholder} aria-label={placeholder} data-testid={testId} autoFocus={autoFocus}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
          className="block w-full resize-none bg-transparent px-3 pt-2 text-[13px] leading-relaxed outline-none placeholder:text-muted-foreground" />
        <div className="flex items-center justify-between px-2 pb-1.5">
          <span className="text-[11px] text-muted-foreground">@ to mention · Enter to send</span>
          <button type="button" onClick={() => void send()} disabled={busy || !text.trim()} data-testid={`${testId}-send`} className="rounded px-2 py-1 text-[12px] text-ink transition-opacity hover:bg-ink/[0.08] disabled:opacity-40">Send</button>
        </div>
      </div>
    </div>
  );
}

export function CommentsPanel({ boardId, social, loading, error, focus, onFocus, onChanged, onClose, onShowImage }: {
  boardId: string; social: Social | undefined; loading: boolean; error: unknown;
  /** null = everything; "" = the board itself; otherwise an asset id. */
  focus: string | null; onFocus: (f: string | null) => void; onChanged: () => void; onClose: () => void; onShowImage: (assetId: string) => void;
}) {
  const ws = useWorkspace();
  const assets = useBoardAssets((s) => s.assets);
  const [showResolved, setShowResolved] = useState(false);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const threads = useMemo(() => {
    const all = social?.comments ?? [];
    const tops = all.filter((c) => !c.parent_id && (focus === null || (c.asset_id ?? "") === focus));
    return tops.map((t) => ({ top: t, replies: all.filter((c) => c.parent_id === t.id) })).sort((a, b) => b.top.created_at.localeCompare(a.top.created_at));
  }, [social, focus]);
  const open = threads.filter((t) => !t.top.resolved_at);
  const resolved = threads.filter((t) => t.top.resolved_at);
  const focusAsset = focus ? assets[focus] : undefined;

  async function post(body: string, parent?: string) {
    await apiFetch(`/api/boards/${boardId}/social`, { method: "POST", body: JSON.stringify({ body, asset_id: parent ? undefined : focus || null, parent_id: parent ?? null }) });
    setReplyTo(null);
    onChanged();
  }
  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
      onChanged();
    } catch (e) {
      toast.error(e);
    }
  }
  const canModerate = (c: BoardComment) => c.author_id === ws.userId || canEdit(ws);

  const thread = ({ top, replies }: (typeof threads)[number]) => (
    <li key={top.id} className={cn("rounded-lg border p-3", top.resolved_at && "opacity-70")} data-testid="comment-thread">
      {top.asset_id && focus === null && assets[top.asset_id] && (
        <button type="button" onClick={() => onShowImage(top.asset_id!)} className="mb-2 flex items-center gap-2 text-[11px] text-muted-foreground hover:text-ink" title="Show this image">
          <img src={assets[top.asset_id]!.thumb_url} alt="" className="size-8 rounded object-cover" /> On this image
        </button>
      )}
      {[top, ...replies].map((c, i) => (
        <div key={c.id} className={cn(i > 0 && "mt-2 border-l border-border pl-3")} data-testid="comment">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[12px] font-medium">{c.author_name}</span>
            <span className="text-[11px] text-muted-foreground">{when(c.created_at)}</span>
          </div>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed"><Body c={c} members={social?.members ?? []} me={ws.userId} /></p>
          {c.author_id === ws.userId && i > 0 && (
            <button type="button" className="mt-0.5 text-[11px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => void act(() => apiFetch(`/api/boards/${boardId}/social?comment_id=${c.id}`, { method: "DELETE" }))}>Delete</button>
          )}
        </div>
      ))}
      <div className="mt-2 flex items-center gap-3 text-[12px] text-muted-foreground">
        {!top.resolved_at && <button type="button" className="flex items-center gap-1 hover:text-ink" onClick={() => setReplyTo(replyTo === top.id ? null : top.id)} data-testid="comment-reply"><CornerDownRight className="size-3.5" /> Reply</button>}
        {canModerate(top) && (top.resolved_at
          ? <button type="button" className="flex items-center gap-1 hover:text-ink" onClick={() => void act(() => apiFetch(`/api/boards/${boardId}/social`, { method: "PATCH", body: JSON.stringify({ comment_id: top.id, resolved: false }) }))}><RotateCcw className="size-3.5" /> Reopen</button>
          : <button type="button" className="flex items-center gap-1 hover:text-ink" data-testid="comment-resolve" onClick={() => void act(() => apiFetch(`/api/boards/${boardId}/social`, { method: "PATCH", body: JSON.stringify({ comment_id: top.id, resolved: true }) }))}><Check className="size-3.5" /> Resolve</button>)}
        {canModerate(top) && <button type="button" className="ml-auto flex items-center gap-1 hover:text-danger" aria-label="Delete this thread" onClick={() => { if (window.confirm("Delete this comment and its replies?")) void act(() => apiFetch(`/api/boards/${boardId}/social?comment_id=${top.id}`, { method: "DELETE" })); }}><Trash2 className="size-3.5" /></button>}
      </div>
      {replyTo === top.id && <div className="mt-2"><Composer members={social?.members ?? []} placeholder="Reply" onSend={(b) => post(b, top.id)} testId="reply-input" autoFocus /></div>}
    </li>
  );

  return (
    <aside className="flex w-[340px] max-w-full shrink-0 flex-col border-l bg-white max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-[400]" aria-label="Comments" data-testid="comments-panel">
      <div className="flex items-center justify-between border-b px-4 py-3">
        <h2 className="text-sm font-medium">Comments</h2>
        <button type="button" onClick={onClose} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-ink" aria-label="Close comments"><X className="size-4" /></button>
      </div>
      <div className="flex items-center gap-2 border-b px-4 py-2 text-[12px]">
        {focus === null ? <span className="text-muted-foreground">Everything on this board</span> : (
          <>
            {focusAsset ? <img src={focusAsset.thumb_url} alt="" className="size-8 rounded object-cover" /> : null}
            <span>{focus === "" ? "About the board" : "About this image"}</span>
            <button type="button" className="ml-auto text-muted-foreground underline-offset-2 hover:text-ink hover:underline" onClick={() => onFocus(null)} data-testid="comments-show-all">Show all</button>
          </>
        )}
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-3">
        {loading ? <div className="grid place-items-center py-10"><Spinner /></div>
          : error ? <p className="rounded-md border border-danger/40 p-3 text-[13px] text-danger">Comments could not be loaded. <button type="button" className="underline" onClick={onChanged}>Try again</button></p>
          : threads.length === 0 ? (
            <div className="py-8 text-center">
              <p className="font-serif text-[22px] leading-tight">No comments yet</p>
              <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{focus ? "Say what works or does not work about this image." : "Leave a note for the team, or select an image and comment on it."}</p>
            </div>
          ) : (
            <>
              <ul className="space-y-2">{open.map(thread)}</ul>
              {resolved.length > 0 && (
                <>
                  <button type="button" className="mt-3 text-[12px] text-muted-foreground underline-offset-2 hover:text-ink hover:underline" onClick={() => setShowResolved((s) => !s)} aria-expanded={showResolved} data-testid="comments-resolved-toggle">
                    {showResolved ? "Hide" : "Show"} {resolved.length} resolved
                  </button>
                  {showResolved && <ul className="mt-2 space-y-2">{resolved.map(thread)}</ul>}
                </>
              )}
            </>
          )}
      </div>
      <div className="border-t p-3">
        <Composer members={social?.members ?? []} placeholder={focus ? "Comment on this image" : "Comment on the board"} onSend={(b) => post(b)} testId="comment-input" />
      </div>
    </aside>
  );
}
