"use client";
/**
 * The public share page (`/review/<token>`): a client review, a designer brief or a presentation.
 * No account, no app chrome, no workspace details: the agency's name, the chosen images and what
 * this link allows. An unknown, expired or revoked link shows the same "not available" state.
 */
import { useCallback, useEffect, useState } from "react";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Label, Skeleton } from "@/components/ui/primitives";
import { ReviewBoard, type BoardComment, type BoardImage } from "./review-board";
import { BriefDocument, PresentationDocument, type BriefDoc, type PresentationDoc } from "./document-view";

interface PublicReview {
  kind: "review" | "brief" | "presentation";
  title: string;
  message: string | null;
  agency_name: string;
  round: number;
  expires_at: string;
  permissions: { comment: boolean; decide: boolean; download: boolean };
  images: { key: number; width: number | null; height: number | null; available: boolean; has_previous: boolean; decision: BoardImage["decision"] }[];
  comments: BoardComment[];
  document: Record<string, unknown> | null;
  has_logo: boolean;
}
type State = { s: "loading" } | { s: "unavailable" } | { s: "locked" } | { s: "limited" } | { s: "error"; message: string } | { s: "ready"; data: PublicReview };

const NAME_KEY = "review-name";

class Failure extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function PublicReviewPage({ token }: { token: string }) {
  const base = `/api/reviews/public/${token}`;
  const [state, setState] = useState<State>({ s: "loading" });
  const [name, setName] = useState("");
  const [nameDraft, setNameDraft] = useState("");

  const call = useCallback(async (path: string, init?: RequestInit): Promise<PublicReview> => {
    const res = await fetch(`${base}${path}`, { ...init, headers: init?.body ? { "Content-Type": "application/json" } : undefined, cache: "no-store" });
    const body = (await res.json().catch(() => null)) as (PublicReview & { message?: string; issues?: { message: string }[] }) | null;
    if (!res.ok) throw new Failure(res.status, body?.issues?.[0]?.message ?? body?.message ?? "That did not work. Try again.");
    return body as PublicReview;
  }, [base]);

  const load = useCallback(async () => {
    try {
      setState({ s: "ready", data: await call("") });
    } catch (e) {
      const status = e instanceof Failure ? e.status : 0;
      setState(status === 404 ? { s: "unavailable" } : status === 401 ? { s: "locked" } : status === 429 ? { s: "limited" } : { s: "error", message: e instanceof Error ? e.message : "Could not load this page" });
    }
  }, [call]);

  useEffect(() => {
    void load();
    try {
      setName(window.localStorage.getItem(NAME_KEY) ?? "");
    } catch {
      // Storage can be blocked: the name is then asked once per visit.
    }
  }, [load]);

  function saveName(e: React.FormEvent) {
    e.preventDefault();
    const n = nameDraft.trim().slice(0, 80);
    if (!n) return;
    setName(n);
    try {
      window.localStorage.setItem(NAME_KEY, n);
    } catch {
      // ignore
    }
  }

  async function write(path: string, body: Record<string, unknown>) {
    try {
      const data = await call(path, { method: "POST", body: JSON.stringify({ ...body, name }) });
      setState({ s: "ready", data });
    } catch (e) {
      if (e instanceof Failure && e.status === 404) setState({ s: "unavailable" });
      if (e instanceof Failure && e.status === 401) setState({ s: "locked" });
      throw e;
    }
  }

  if (state.s === "loading") {
    return <main className="mx-auto max-w-6xl px-5 py-12" data-testid="review-loading"><Skeleton className="h-4 w-32" /><Skeleton className="mt-4 h-12 w-80 max-w-full" /><div className="mt-10 grid grid-cols-2 gap-3 md:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="aspect-[4/5]" />)}</div></main>;
  }
  if (state.s === "unavailable") {
    return (
      <Notice testId="review-unavailable" title="This link is not available" body="It may have expired or been switched off. Ask the person who sent it for a new one." />
    );
  }
  if (state.s === "limited") return <Notice testId="review-limited" title="Too many requests" body="Wait a minute, then reload the page." action={<Button variant="outline" onClick={() => { setState({ s: "loading" }); void load(); }}>Reload</Button>} />;
  if (state.s === "error") return <Notice testId="review-error-state" title="This page could not load" body={state.message} action={<Button variant="outline" onClick={() => { setState({ s: "loading" }); void load(); }}>Try again</Button>} />;
  if (state.s === "locked") return <Unlock base={base} onUnlocked={() => { setState({ s: "loading" }); void load(); }} />;

  const d = state.data;
  const img = (key: number, q: string) => `${base}/image/${key}?${q}`;
  const logo = d.has_logo ? img(0, "v=logo") : null;
  if (d.kind !== "review" && d.document) {
    const images = d.images.map((i) => ({ key: i.key, available: i.available, src: i.available ? img(i.key, "size=full") : null }));
    return d.kind === "brief"
      ? <BriefDocument doc={d.document as unknown as BriefDoc} images={images} logo={logo} />
      : <PresentationDocument doc={d.document as unknown as PresentationDoc} images={images} logo={logo} />;
  }

  const images: BoardImage[] = d.images.map((i) => ({
    key: i.key, width: i.width, height: i.height, available: i.available, decision: i.decision,
    src: i.available ? img(i.key, "size=full") : null,
    thumb: i.available ? img(i.key, "size=thumb") : null,
    prevSrc: i.has_previous ? img(i.key, "v=previous&size=full") : null,
    downloadHref: d.permissions.download && i.available ? img(i.key, "download=1") : null,
  }));
  const needsName = (d.permissions.comment || d.permissions.decide) && !name;
  return (
    <main className="mx-auto max-w-6xl px-5 py-10 md:py-14" data-testid="public-review">
      <header className="mb-10">
        <p className="eyebrow text-muted-foreground" data-testid="review-agency">{d.agency_name}{d.round > 1 ? ` · Round ${d.round}` : ""}</p>
        <h1 className="mt-3 font-serif text-[40px] leading-[1.05] md:text-[56px]" data-testid="review-title">{d.title}</h1>
        {d.message && <p className="mt-4 max-w-2xl whitespace-pre-wrap text-[15px] leading-relaxed text-muted-foreground">{d.message}</p>}
        {name && (d.permissions.comment || d.permissions.decide) && (
          <p className="mt-4 text-xs text-muted-foreground">Reviewing as <span className="text-foreground" data-testid="reviewer-name">{name}</span>. <button type="button" className="underline underline-offset-2" onClick={() => { setNameDraft(name); setName(""); }}>Change</button></p>
        )}
      </header>
      {needsName && (
        <form onSubmit={saveName} className="mb-8 flex max-w-md flex-wrap items-end gap-2" data-testid="name-form">
          <div className="grid flex-1 gap-1.5">
            <Label htmlFor="reviewer-name-input">Your name</Label>
            <Input id="reviewer-name-input" value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} maxLength={80} placeholder="So the team knows who is commenting" autoComplete="name" data-testid="name-input" />
          </div>
          <Button type="submit" disabled={!nameDraft.trim()} data-testid="name-save">Start reviewing</Button>
        </form>
      )}
      {d.images.length === 0 ? (
        <p className="text-sm text-muted-foreground">There are no images on this link.</p>
      ) : (
        <ReviewBoard
          images={images}
          comments={d.comments}
          canComment={d.permissions.comment}
          canDecide={d.permissions.decide}
          ready={!needsName}
          identity={needsName ? <p className="mb-4 rounded-md border border-border p-3 text-sm text-muted-foreground" data-testid="name-needed">Close this and enter your name at the top of the page to comment or decide.</p> : undefined}
          onComment={(c) => write("/comments", c)}
          onDecision={(dec) => write("/decisions", dec)}
        />
      )}
      <footer className="mt-14 border-t border-border pt-4 text-xs text-muted-foreground">
        Shared privately by {d.agency_name}. This link stops working on {new Date(d.expires_at).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}.
      </footer>
    </main>
  );
}

function Notice({ title, body, action, testId }: { title: string; body: string; action?: React.ReactNode; testId: string }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-6 text-center" data-testid={testId}>
      <h1 className="font-serif text-[36px] leading-tight">{title}</h1>
      <p className="mt-3 max-w-sm text-sm leading-relaxed text-muted-foreground">{body}</p>
      {action && <div className="mt-6">{action}</div>}
    </main>
  );
}

function Unlock({ base, onUnlocked }: { base: string; onUnlocked: () => void }) {
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`${base}/unlock`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ passcode }) });
      if (res.ok) return onUnlocked();
      setError(res.status === 429 ? "Too many attempts. Wait ten minutes and try again." : res.status === 404 ? "This link is not available." : "That passcode is not right.");
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-6" data-testid="review-locked">
      <Lock className="size-5 text-muted-foreground" strokeWidth={1.5} />
      <h1 className="mt-4 font-serif text-[36px] leading-tight">Enter the passcode</h1>
      <p className="mt-2 max-w-sm text-center text-sm text-muted-foreground">The person who sent this link also sent a passcode.</p>
      <form onSubmit={submit} className="mt-6 flex w-full max-w-xs flex-col gap-3">
        <Label htmlFor="passcode" className="sr-only">Passcode</Label>
        <Input id="passcode" type="password" value={passcode} onChange={(e) => setPasscode(e.target.value)} autoFocus autoComplete="off" data-testid="passcode-input" />
        <Button type="submit" loading={busy} disabled={!passcode} data-testid="passcode-submit">Open</Button>
        {error && <p role="alert" className="text-center text-sm text-danger" data-testid="passcode-error">{error}</p>}
      </form>
    </main>
  );
}
