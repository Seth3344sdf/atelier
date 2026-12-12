"use client";
/**
 * The review surface, shared by the public review page and the in-app view of a link: a grid of
 * the images, and for one image at a time its comment threads (optionally pinned to a point on the
 * image), the decision buttons and a side-by-side comparison with the previous round.
 */
import { useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Columns2, Download, ImageOff, MapPin, MessageSquare, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export interface BoardDecision {
  decision: "approved" | "changes_requested" | "rejected";
  reason: string | null;
  by: string;
  at: string;
  from?: "team" | "client";
}
export interface BoardImage {
  key: number;
  src: string | null;
  thumb: string | null;
  prevSrc: string | null;
  available: boolean;
  width: number | null;
  height: number | null;
  /** The client's current decision. */
  decision: BoardDecision | null;
  /** Team view: the signed-in person's own latest decision, so "Approve" reflects theirs, not the client's. */
  ownDecision?: BoardDecision["decision"] | null;
  /** Every decision on this image, oldest first (team view). */
  history?: BoardDecision[];
  downloadHref?: string | null;
}
export interface BoardComment {
  id: string;
  image: number;
  parent_id: string | null;
  author: string;
  from: "team" | "client";
  body: string;
  pin: { x: number; y: number } | null;
  resolved: boolean;
  at: string;
}
export interface ReviewBoardProps {
  images: BoardImage[];
  comments: BoardComment[];
  canComment: boolean;
  canDecide: boolean;
  /** Team only: resolve and reopen threads. */
  onResolve?: (commentId: string, resolved: boolean) => Promise<void>;
  onComment: (c: { image: number; body: string; pin: { x: number; y: number } | null; parent_id: string | null }) => Promise<void>;
  onDecision: (d: { image: number; decision: "approved" | "changes_requested"; reason?: string }) => Promise<void>;
  /** Shown above the comment box when the reviewer still has to say who they are. */
  identity?: React.ReactNode;
  /** False until the reviewer has given a name (public page). */
  ready?: boolean;
}

export const DECISION_LABEL: Record<BoardDecision["decision"], string> = { approved: "Approved", changes_requested: "Changes requested", rejected: "Rejected" };
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function DecisionBadge({ decision }: { decision: BoardDecision["decision"] }) {
  return <Badge tone={decision === "approved" ? "success" : "warning"}>{DECISION_LABEL[decision]}</Badge>;
}

function Placeholder({ className }: { className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 bg-muted text-muted-foreground", className)} data-testid="image-unavailable">
      <ImageOff className="size-5" strokeWidth={1.5} />
      <span className="text-xs">No longer available</span>
    </div>
  );
}

export function ReviewBoard(props: ReviewBoardProps) {
  const { images, comments } = props;
  const [open, setOpen] = useState<number | null>(null);
  const current = open === null ? null : images.find((i) => i.key === open) ?? null;
  const threadsFor = (key: number) => comments.filter((c) => c.image === key && !c.parent_id);
  const decided = images.filter((i) => i.decision).length;

  return (
    <div>
      {props.canDecide && !props.onResolve && images.length > 0 && (
        <p className="mb-5 text-sm text-muted-foreground" data-testid="review-progress">
          {decided} of {images.length} decided{decided === images.length ? ". Thank you: the team has been told." : ". Open an image to approve it or ask for changes."}
        </p>
      )}
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4" data-testid="review-grid">
        {images.map((img) => {
          const open_ = threadsFor(img.key).filter((c) => !c.resolved).length;
          return (
            <li key={img.key}>
              <button type="button" onClick={() => setOpen(img.key)} data-testid={`review-image-${img.key}`} aria-label={`Open image ${img.key + 1}`}
                className="group relative block w-full overflow-hidden rounded-md bg-muted text-left">
                {img.available && img.thumb ? (
                  <img src={img.thumb} alt={`Image ${img.key + 1}`} loading="lazy" className="aspect-[4/5] w-full object-cover transition-opacity group-hover:opacity-90" />
                ) : (
                  <Placeholder className="aspect-[4/5] w-full" />
                )}
                <span className="absolute left-2 top-2 rounded-sm bg-black/60 px-1.5 py-0.5 font-mono text-[11px] text-paper">{String(img.key + 1).padStart(2, "0")}</span>
                <span className="absolute inset-x-2 bottom-2 flex flex-wrap items-center gap-1.5">
                  {img.decision && <span className={cn("rounded-sm px-1.5 py-0.5 text-xs font-medium", img.decision.decision === "approved" ? "bg-success text-[#08080a]" : "bg-warning text-[#08080a]")}>{DECISION_LABEL[img.decision.decision]}</span>}
                  {open_ > 0 && <span className="flex items-center gap-1 rounded-sm bg-black/60 px-1.5 py-0.5 text-xs text-paper"><MessageSquare className="size-3" /> {open_}</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <Dialog open={current !== null} onOpenChange={(o) => !o && setOpen(null)}>
        {current && (
          <DialogContent title={`Image ${current.key + 1} of ${images.length}`} wide className="max-w-6xl p-5 md:p-7">
            <ImagePanel {...props} image={current} threads={threadsFor(current.key)} replies={comments.filter((c) => c.image === current.key && c.parent_id)}
              onPrev={current.key > 0 ? () => setOpen(current.key - 1) : undefined} onNext={current.key < images.length - 1 ? () => setOpen(current.key + 1) : undefined} />
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function ImagePanel({ image, threads, replies, onPrev, onNext, ...p }: ReviewBoardProps & { image: BoardImage; threads: BoardComment[]; replies: BoardComment[]; onPrev?: () => void; onNext?: () => void }) {
  const [compare, setCompare] = useState(false);
  const [pinning, setPinning] = useState(false);
  const [pin, setPin] = useState<{ x: number; y: number } | null>(null);
  const [body, setBody] = useState("");
  const [reason, setReason] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState("");
  const [focus, setFocus] = useState<string | null>(null);
  const imgRef = useRef<HTMLDivElement>(null);
  const pinned = useMemo(() => threads.filter((t) => t.pin), [threads]);
  const ready = p.ready !== false;

  async function run(tag: string, fn: () => Promise<void>) {
    setBusy(tag);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  }
  function place(e: React.MouseEvent) {
    if (!pinning || !imgRef.current) return;
    const r = imgRef.current.getBoundingClientRect();
    setPin({ x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) });
    setPinning(false);
  }
  const send = () => run("comment", async () => {
    await p.onComment({ image: image.key, body: body.trim(), pin, parent_id: null });
    setBody("");
    setPin(null);
    setPinning(false);
  });

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div>
        <div className={cn("grid gap-2", compare && image.prevSrc ? "grid-cols-2" : "grid-cols-1")}>
          {compare && image.prevSrc && (
            <figure>
              <img src={image.prevSrc} alt="Previous version" className="max-h-[68vh] w-full rounded-md object-contain" data-testid="compare-previous" />
              <figcaption className="eyebrow mt-2 text-muted-foreground">Previous round</figcaption>
            </figure>
          )}
          <figure>
            <div ref={imgRef} onClick={place} className={cn("relative mx-auto w-fit max-w-full", pinning && "cursor-crosshair")} data-testid="review-canvas">
              {image.available && image.src ? (
                <img src={image.src} alt={`Image ${image.key + 1}`} className="max-h-[68vh] max-w-full rounded-md object-contain" />
              ) : (
                <Placeholder className="h-72 w-72 rounded-md" />
              )}
              {pinned.map((t, i) => (
                <button key={t.id} type="button" onClick={(e) => { e.stopPropagation(); setFocus(t.id); }} title={t.body}
                  aria-label={`Pin ${i + 1}: ${t.body.slice(0, 60)}`} data-testid="review-pin"
                  className={cn("absolute flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-black/40 text-[11px] font-semibold text-[#08080a] shadow-soft",
                    t.resolved ? "bg-paper/60" : "bg-accent", focus === t.id && "ring-2 ring-paper")}
                  style={{ left: `${t.pin!.x * 100}%`, top: `${t.pin!.y * 100}%` }}>{i + 1}</button>
              ))}
              {pin && <span className="absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-paper bg-accent/80" style={{ left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }} data-testid="review-pin-draft" />}
            </div>
            {compare && image.prevSrc && <figcaption className="eyebrow mt-2 text-muted-foreground">This round</figcaption>}
          </figure>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={onPrev} disabled={!onPrev} aria-label="Previous image"><ArrowLeft /></Button>
          <Button size="sm" variant="ghost" onClick={onNext} disabled={!onNext} aria-label="Next image" data-testid="review-next"><ArrowRight /></Button>
          {image.prevSrc && <Button size="sm" variant="outline" onClick={() => setCompare((v) => !v)} aria-pressed={compare} data-testid="compare-toggle"><Columns2 /> {compare ? "Hide previous round" : "Compare with previous round"}</Button>}
          {image.downloadHref && <Button size="sm" variant="outline" asChild><a href={image.downloadHref} download data-testid="review-download"><Download /> Download</a></Button>}
        </div>
      </div>

      <div className="min-w-0">
        {p.identity}
        {p.canDecide && (
          <section aria-label="Decision" className="mb-5 border-b border-border pb-5">
            {image.decision && (
              <p className="mb-3 text-sm" data-testid="current-decision">
                {p.onResolve && <span className="text-muted-foreground">Client: </span>}
                <DecisionBadge decision={image.decision.decision} /> <span className="text-muted-foreground">by {image.decision.by}, {when(image.decision.at)}</span>
                {image.decision.reason && <span className="mt-1 block text-muted-foreground">“{image.decision.reason}”</span>}
              </p>
            )}
            {asking ? (
              <div className="grid gap-2">
                <label htmlFor="change-note" className="text-sm font-medium">What should change?</label>
                <Textarea id="change-note" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={2000} placeholder="Be specific: what, and where in the image" data-testid="change-note" autoFocus />
                <div className="flex gap-2">
                  <Button size="sm" loading={busy === "changes"} disabled={!ready || reason.trim().length < 3}
                    onClick={() => run("changes", async () => { await p.onDecision({ image: image.key, decision: "changes_requested", reason: reason.trim() }); setReason(""); setAsking(false); })} data-testid="send-changes">Send request</Button>
                  <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" loading={busy === "approve"} disabled={!ready || (image.ownDecision !== undefined ? image.ownDecision : image.decision?.decision) === "approved"}
                  onClick={() => run("approve", () => p.onDecision({ image: image.key, decision: "approved" }))} data-testid="approve"><Check /> Approve</Button>
                <Button size="sm" variant="outline" disabled={!ready} onClick={() => setAsking(true)} data-testid="request-changes"><RotateCcw /> Request changes</Button>
              </div>
            )}
          </section>
        )}
        {image.history && image.history.length > 0 && (
          <section aria-label="Decision history" className="mb-5 border-b border-border pb-5">
            <h3 className="eyebrow mb-2 text-muted-foreground">Decisions</h3>
            <ul className="grid gap-2 text-sm" data-testid="decision-history">
              {image.history.map((d, i) => (
                <li key={i}><DecisionBadge decision={d.decision} /> <span className="text-muted-foreground">{d.by} ({d.from === "client" ? "client" : "team"}), {when(d.at)}</span>{d.reason && <span className="block text-muted-foreground">“{d.reason}”</span>}</li>
              ))}
            </ul>
          </section>
        )}

        <section aria-label="Comments">
          <h3 className="eyebrow mb-2 text-muted-foreground">Comments</h3>
          {threads.length === 0 ? (
            <p className="mb-3 text-sm text-muted-foreground">{p.canComment ? "No comments yet. Pin one to the exact spot you mean." : "No comments."}</p>
          ) : (
            <ul className="mb-4 grid gap-3" data-testid="review-threads">
              {threads.map((t) => {
                const n = pinned.indexOf(t);
                return (
                  <li key={t.id} className={cn("rounded-md border border-border p-3 text-sm", focus === t.id && "border-ink/50", t.resolved && "opacity-60")} data-testid="review-thread">
                    <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                      {n >= 0 && <span className="flex size-4 items-center justify-center rounded-full bg-accent text-[10px] font-semibold text-[#08080a]">{n + 1}</span>}
                      <span className="font-medium text-foreground">{t.author}</span>{t.from === "client" ? "client" : "team"} · {when(t.at)}{t.resolved && <Badge>Resolved</Badge>}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap break-words">{t.body}</p>
                    {replies.filter((r) => r.parent_id === t.id).map((r) => (
                      <div key={r.id} className="mt-2 border-l border-border pl-3">
                        <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground">{r.author}</span> {r.from === "client" ? "client" : "team"} · {when(r.at)}</p>
                        <p className="mt-0.5 whitespace-pre-wrap break-words">{r.body}</p>
                      </div>
                    ))}
                    {replyTo === t.id ? (
                      <div className="mt-2 grid gap-2">
                        <Textarea aria-label="Reply" value={replyBody} onChange={(e) => setReplyBody(e.target.value)} maxLength={2000} className="min-h-14" data-testid="reply-body" autoFocus />
                        <div className="flex gap-2">
                          <Button size="sm" loading={busy === `reply-${t.id}`} disabled={!ready || !replyBody.trim()} data-testid="send-reply"
                            onClick={() => run(`reply-${t.id}`, async () => { await p.onComment({ image: image.key, body: replyBody.trim(), pin: null, parent_id: t.id }); setReplyBody(""); setReplyTo(null); })}>Reply</Button>
                          <Button size="sm" variant="ghost" onClick={() => setReplyTo(null)}>Cancel</Button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-2 flex gap-3 text-xs">
                        {p.canComment && <button type="button" className="underline underline-offset-2" onClick={() => { setReplyTo(t.id); setReplyBody(""); }} data-testid="reply">Reply</button>}
                        {p.onResolve && <button type="button" className="underline underline-offset-2" disabled={busy !== null} data-testid="resolve"
                          onClick={() => run(`resolve-${t.id}`, () => p.onResolve!(t.id, !t.resolved))}>{t.resolved ? "Reopen" : "Resolve"}</button>}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {p.canComment && (
            <div className="grid gap-2">
              <Textarea aria-label="Add a comment" value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} placeholder="Add a comment" data-testid="comment-body" />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" loading={busy === "comment"} disabled={!ready || !body.trim()} onClick={send} data-testid="send-comment">Comment</Button>
                <Button size="sm" variant={pinning ? "default" : "outline"} onClick={() => { if (pin) { setPin(null); setPinning(false); } else setPinning((v) => !v); }} aria-pressed={pinning} data-testid="pin-toggle">
                  <MapPin /> {pin ? "Remove pin" : pinning ? "Click the image" : "Pin to the image"}
                </Button>
              </div>
            </div>
          )}
          {error && <p role="alert" className="mt-3 text-sm text-danger" data-testid="review-error">{error}</p>}
        </section>
      </div>
    </div>
  );
}
