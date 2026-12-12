"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import type { PaletteColour } from "@/lib/dna/profile";

type Visibility = "link" | "private" | "off";

async function copyText(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error("Could not copy. Select the text and copy it by hand.");
  }
}

const loginHref = (token: string) => `/login?next=${encodeURIComponent(`/dna/${token}?claim=1`)}`;

/** Share, download and "create with this taste": the three actions under the name. */
export function HeroActions({ token, url, name, owner, signedIn, claimed, workspaceSlug, shareable }: {
  token: string; url: string; name: string; owner: boolean; signedIn: boolean; claimed: boolean; workspaceSlug: string | null; shareable: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const share = async () => {
    if (!shareable) return;
    const data: ShareData = { title: `${name} · Taste DNA`, text: `My taste came out as ${name}.`, url };
    if (typeof navigator.share === "function") {
      try {
        // Share the story card itself where the device can; otherwise the link.
        const res = await fetch(`/api/dna/${token}/card/story`);
        const file = res.ok ? new File([await res.blob()], "taste-dna-story.png", { type: "image/png" }) : null;
        if (file && navigator.canShare?.({ files: [file] })) await navigator.share({ ...data, files: [file] });
        else await navigator.share(data);
        return;
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") return; // the person closed the share sheet
      }
    }
    await copyText(url, "Link copied");
  };

  const create = async () => {
    if (claimed && workspaceSlug) return router.push(`/w/${workspaceSlug}/dna/make`);
    if (!signedIn) return router.push(loginHref(token));
    setBusy(true);
    try {
      const out = await apiFetch<{ workspace_slug: string }>(`/api/dna/${token}/claim`, { method: "POST" });
      router.push(`/w/${out.workspace_slug}/dna/make`);
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };

  return (
    <div className="mt-10">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="lg" variant="accent" onClick={() => void share()} disabled={!shareable} data-testid="dna-share">Share</Button>
        <a href={`/api/dna/${token}/card/story?download=1`} download="taste-dna-story.png" className={cn(buttonVariants({ variant: "outline", size: "lg" }), !shareable && "pointer-events-none opacity-45")} aria-disabled={!shareable} data-testid="dna-download">Download</a>
        {owner ? (
          <Button size="lg" variant="outline" onClick={() => void create()} loading={busy} data-testid="dna-create">Create with this taste</Button>
        ) : (
          <Link href="/quiz" className={buttonVariants({ variant: "outline", size: "lg" })} data-testid="dna-take-quiz">Find your own</Link>
        )}
      </div>
      {!shareable && <p className="mt-3 text-[13px] text-muted-foreground">Sharing and cards are off while this result is not set to “Anyone with the link”. Change it under “Who can see this” below.</p>}
      {owner && !signedIn && <p className="mt-3 text-[13px] text-muted-foreground">Creating images needs a free account. Your result comes with you.</p>}
    </div>
  );
}

/** The palette as one band of colour; each swatch copies its hex. */
export function PaletteBand({ palette }: { palette: PaletteColour[] }) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (hex: string) => {
    await copyText(hex.toUpperCase(), `${hex.toUpperCase()} copied`);
    setCopied(hex);
    window.setTimeout(() => setCopied((c) => (c === hex ? null : c)), 1600);
  };
  if (palette.length === 0) return <p className="mx-auto mt-4 max-w-6xl px-5 text-sm text-muted-foreground md:px-8">No palette yet: nothing was picked.</p>;
  return (
    <ul className="mx-auto mt-5 grid max-w-6xl grid-cols-3 px-5 md:grid-cols-6 md:px-8" data-testid="dna-palette">
      {palette.map((c) => (
        <li key={c.hex}>
          <button type="button" onClick={() => void copy(c.hex)} className="group block w-full text-left outline-none" aria-label={`Copy ${c.hex.toUpperCase()}, ${c.role}: ${c.name}`} data-testid="dna-swatch">
            <span className="block h-28 w-full transition-[filter] group-hover:brightness-110 group-focus-visible:ring-2 group-focus-visible:ring-inset group-focus-visible:ring-ink md:h-44" style={{ background: c.hex }} />
            <span className="block pb-3 pr-2 pt-3">
              <span className="eyebrow block text-muted-foreground">{c.role}</span>
              <span className="mt-1 flex items-center gap-1.5 font-mono text-[13px] text-ink">
                {c.hex.toUpperCase()}
                {copied === c.hex ? <Check className="size-3.5 text-success" aria-hidden /> : <Copy className="size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden />}
              </span>
              <span className="mt-0.5 block text-[12px] capitalize text-muted-foreground">{c.name}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const VISIBILITY: { value: Visibility; label: string; text: string }[] = [
  { value: "link", label: "Anyone with the link", text: "People you send the link to can open the page and the cards. It is not listed or searchable anywhere." },
  { value: "private", label: "Only me", text: "Only this browser, or your account once you have saved it, can open the page." },
  { value: "off", label: "Switched off", text: "The page, the cards, comparisons and the guessing game stop working for everyone else. Nothing is deleted." },
];

function LinkRow({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="mt-3 flex items-center gap-2">
      <input readOnly value={value} aria-label={label} onFocus={(e) => e.currentTarget.select()} className="h-9 min-w-0 flex-1 rounded-md border border-border bg-transparent px-3 font-mono text-[12px] text-ink outline-none focus-visible:border-ink/50" data-testid={testId} />
      <Button variant="outline" size="sm" onClick={() => void copyText(value, "Link copied")}>Copy</Button>
    </div>
  );
}

/** Everything only the person who took the quiz can do with a result. */
export function OwnerPanel(props: {
  token: string; url: string; appUrl: string; visibility: Visibility; signedIn: boolean; claimed: boolean; workspaceSlug: string | null;
  challengeToken: string | null; comparisons: { token: string; name: string }[]; guessRounds: { score: number; total: number }[];
  autoClaim: boolean; fromOnboarding: boolean;
}) {
  const router = useRouter();
  const [visibility, setVisibilityState] = useState(props.visibility);
  const [claimed, setClaimed] = useState(props.claimed);
  const [slug, setSlug] = useState(props.workspaceSlug);
  const [claiming, setClaiming] = useState(false);
  const [challenge, setChallenge] = useState(props.challengeToken);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [board, setBoard] = useState<{ slug: string; id: string } | null>(null);
  const tried = useRef(false);

  const claim = useCallback(async () => {
    setClaiming(true);
    try {
      const out = await apiFetch<{ workspace_slug: string; already: boolean }>(`/api/dna/${props.token}/claim`, { method: "POST" });
      setClaimed(true);
      setSlug(out.workspace_slug);
      if (!out.already) toast.success("Saved as your personal taste profile");
      router.replace(`/dna/${props.token}`);
      router.refresh();
    } catch (e) {
      toast.error(e);
    } finally {
      setClaiming(false);
    }
  }, [props.token, router]);

  // Arriving back from sign-up: keep the result without another click.
  useEffect(() => {
    if (props.autoClaim && props.signedIn && !props.claimed && !tried.current) {
      tried.current = true;
      void claim();
    }
  }, [props.autoClaim, props.signedIn, props.claimed, claim]);

  const setVisibility = async (v: Visibility) => {
    const before = visibility;
    setVisibilityState(v);
    try {
      await apiFetch(`/api/dna/${props.token}`, { method: "PATCH", body: JSON.stringify({ visibility: v }) });
      toast.success(v === "link" ? "Anyone with the link can see this" : v === "private" ? "Only you can see this now" : "Switched off");
      router.refresh();
    } catch (e) {
      setVisibilityState(before);
      toast.error(e);
    }
  };

  const remove = async () => {
    setBusy("delete");
    try {
      await apiFetch(`/api/dna/${props.token}`, { method: "DELETE" });
      window.sessionStorage.removeItem("atelier_quiz_token");
      router.push("/quiz");
    } catch (e) {
      toast.error(e);
      setBusy(null);
    }
  };

  const toggleChallenge = async (on: boolean) => {
    setBusy("challenge");
    try {
      const out = await apiFetch<{ challenge_token: string | null }>(`/api/dna/${props.token}/challenge`, { method: "POST", body: JSON.stringify({ on }) });
      setChallenge(out.challenge_token);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  const openBoard = async () => {
    setBusy("board");
    try {
      const out = await apiFetch<{ board_id: string; workspace_slug: string }>(`/api/dna/${props.token}/board`, { method: "POST" });
      setBoard({ slug: out.workspace_slug, id: out.board_id });
      toast.success("Board created");
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  const off = visibility !== "link";
  return (
    <section className="mx-auto max-w-6xl px-5 pt-20 md:px-8 md:pt-28" aria-labelledby="dna-owner" data-testid="dna-owner">
      <div className="border-t border-border pt-12">
        <p className="eyebrow text-muted-foreground">Only you see this part</p>
        <h2 id="dna-owner" className="mt-4 font-serif text-[40px] leading-none md:text-[56px]">Yours to keep</h2>

        <div className="mt-10 grid gap-x-16 gap-y-12 md:grid-cols-2">
          {/* Keep */}
          <div data-testid="dna-keep">
            <h3 className="text-[17px] font-medium">{claimed ? "Saved to your account" : "Keep this taste"}</h3>
            {claimed ? (
              <>
                <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground" data-testid="dna-claimed">This result is your personal taste profile in Atelier. Images you make can follow it, and it keeps learning from what you save and rate.</p>
                <div className="mt-4 flex flex-wrap items-center gap-4">
                  {slug && <Link href={`/w/${slug}/dna/make`} className={buttonVariants({ variant: "default" })} data-testid="dna-make-link">Make something from it</Link>}
                  {props.fromOnboarding ? <Link href="/onboarding" className="text-[15px] text-ink underline decoration-ink/30 underline-offset-[6px]" data-testid="dna-continue-onboarding">Continue setting up your brand</Link>
                    : slug && <Link href={`/w/${slug}/dna`} className="text-[15px] text-ink underline decoration-ink/30 underline-offset-[6px]">Open in Atelier</Link>}
                </div>
              </>
            ) : props.signedIn ? (
              <>
                <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">Save it as your personal taste profile. It is private to you, separate from any brand profile, and you can reset or delete it later.</p>
                <Button className="mt-4" onClick={() => void claim()} loading={claiming} data-testid="dna-claim">Save to my account</Button>
              </>
            ) : (
              <>
                <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">Right now this result lives in this browser. A free account keeps it, turns it into a personal taste profile and lets you make images that follow it.</p>
                <Link href={loginHref(props.token)} className={cn(buttonVariants({ variant: "default" }), "mt-4")} data-testid="dna-signup">Create a free account</Link>
              </>
            )}
            {props.signedIn && (
              <div className="mt-8">
                <h3 className="text-[17px] font-medium">Open the board in Atelier</h3>
                <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">Copies these public-domain pictures into your library, with their licences and sources, and lays them out on a new board.</p>
                {board ? <Link href={`/w/${board.slug}/boards/${board.id}`} className={cn(buttonVariants({ variant: "outline" }), "mt-4")} data-testid="dna-board-link">Open the board</Link>
                  : <Button variant="outline" className="mt-4" onClick={() => void openBoard()} loading={busy === "board"} data-testid="dna-open-board">Open as a board</Button>}
              </div>
            )}
          </div>

          {/* Friends */}
          <div>
            <h3 className="text-[17px] font-medium">Compare with a friend</h3>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">Send this link. When they finish the quiz you both get a page showing how alike your tastes are, and where they part.</p>
            {off ? <p className="mt-3 text-[13px] text-warning">Comparing needs this result set to “Anyone with the link”.</p>
              : <LinkRow label="Comparison link" value={`${props.appUrl}/quiz?vs=${props.token}`} testId="dna-compare-link" />}
            {props.comparisons.length > 0 && (
              <ul className="mt-4 divide-y divide-border border-y border-border text-[14px]" data-testid="dna-comparisons">
                {props.comparisons.map((c) => (
                  <li key={c.token} className="flex items-center justify-between gap-4 py-2.5">
                    <span>Against <span className="font-serif text-[18px]">{c.name}</span></span>
                    <Link href={`/dna/vs/${c.token}`} className="underline decoration-ink/30 underline-offset-4 hover:decoration-ink">See the comparison</Link>
                  </li>
                ))}
              </ul>
            )}

            <h3 className="mt-10 text-[17px] font-medium">Can a friend guess your picks?</h3>
            <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">They see the pairs you saw and guess which picture you kept. The link shows them your individual picks, so it only exists if you create it.</p>
            {challenge ? (
              <>
                <LinkRow label="Guessing game link" value={`${props.appUrl}/dna/guess/${challenge}`} testId="dna-challenge-link" />
                <button type="button" className="mt-3 text-[13px] text-muted-foreground underline underline-offset-4 hover:text-ink" onClick={() => void toggleChallenge(false)} disabled={busy === "challenge"} data-testid="dna-challenge-off">Switch the game off</button>
              </>
            ) : (
              <Button variant="outline" className="mt-4" onClick={() => void toggleChallenge(true)} loading={busy === "challenge"} disabled={visibility === "off"} data-testid="dna-challenge-on">Create a guessing link</Button>
            )}
            {props.guessRounds.length > 0 && (
              <p className="mt-4 text-[14px] text-muted-foreground" data-testid="dna-guess-rounds">
                {props.guessRounds.length} {props.guessRounds.length === 1 ? "friend has" : "friends have"} played. Scores: {props.guessRounds.map((g) => `${g.score} of ${g.total}`).join(", ")}.
              </p>
            )}
          </div>
        </div>

        {/* Privacy */}
        <div className="mt-14 border-t border-border pt-10">
          <h3 className="text-[17px] font-medium">Who can see this</h3>
          <div role="radiogroup" aria-label="Who can see this result" className="mt-4 grid gap-3 md:grid-cols-3" data-testid="dna-visibility">
            {VISIBILITY.map((o) => {
              const on = visibility === o.value;
              return (
                <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => !on && void setVisibility(o.value)} data-testid={`dna-visibility-${o.value}`}
                  className={cn("rounded-md border p-4 text-left outline-none transition-colors focus-visible:border-ink", on ? "border-ink/60 bg-ink/[0.04]" : "border-border hover:border-ink/30")}>
                  <span className="flex items-center gap-2 text-[15px]">
                    <span className={cn("size-2 rounded-full", on ? "bg-ink" : "border border-ink/40")} aria-hidden />
                    {o.label}
                  </span>
                  <span className="mt-2 block text-[13px] leading-relaxed text-muted-foreground">{o.text}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            {confirmDelete ? (
              <>
                <p className="text-[14px]" role="alert">Delete this result, its cards, comparisons and guesses for good?{claimed ? " Your personal taste profile stays; reset it from the Taste page." : ""}</p>
                <Button variant="danger" size="sm" onClick={() => void remove()} loading={busy === "delete"} data-testid="dna-delete-confirm">Delete</Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>Keep it</Button>
              </>
            ) : (
              <button type="button" className="text-[14px] text-muted-foreground underline underline-offset-4 hover:text-danger" onClick={() => setConfirmDelete(true)} data-testid="dna-delete">Delete this result</button>
            )}
            <Link href="/quiz" className="text-[14px] text-muted-foreground underline underline-offset-4 hover:text-ink">Take the quiz again</Link>
          </div>
        </div>
      </div>
    </section>
  );
}
