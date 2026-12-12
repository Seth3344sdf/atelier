"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Wordmark } from "@/components/ui/wordmark";
import { ApiError, apiFetch, cn } from "@/lib/utils";
import type { PublicImage } from "@/lib/dna/quiz-set";

interface Question {
  index: number;
  total: number;
  left: PublicImage;
  right: PublicImage;
  preload: string[];
}
type Choice = "left" | "right" | "skip" | "neither";
type Phase = "intro" | "starting" | "question" | "finishing" | "error";

const STORE_KEY = "atelier_quiz_token";

function preload(srcs: string[]) {
  for (const src of srcs) {
    const img = new window.Image();
    img.decoding = "async";
    img.src = src;
  }
}

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function Quiz({ total, cover, vs, vsName, vsUnavailable, fromOnboarding, ready }: {
  total: number;
  cover: PublicImage[];
  vs: string | null;
  vsName: string | null;
  vsUnavailable: boolean;
  fromOnboarding: boolean;
  ready: boolean;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("intro");
  const [token, setToken] = useState<string | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [picked, setPicked] = useState<Choice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [resume, setResume] = useState<string | null>(null);
  const shownAt = useRef(0);
  const busy = useRef(false);
  const retry = useRef<(() => void) | null>(null);

  // A quiz left half-way in this tab can be picked up again.
  useEffect(() => {
    const t = window.sessionStorage.getItem(STORE_KEY);
    if (t && !vs) setResume(t);
    preload(cover.map((c) => c.src));
  }, [cover, vs]);

  useEffect(() => {
    if (phase !== "question") return;
    const id = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [phase]);

  const show = useCallback((q: Question) => {
    preload([q.left.small, q.right.small, ...q.preload]);
    setQuestion(q);
    setPicked(null);
    shownAt.current = performance.now();
    setPhase("question");
  }, []);

  const fail = useCallback((e: unknown, again: () => void) => {
    retry.current = again;
    // Only messages the server wrote for people are shown; anything else gets plain words.
    setError(e instanceof ApiError ? e.message : "The server did not answer properly");
    setPhase("error");
    busy.current = false;
  }, []);

  const finish = useCallback((t: string) => {
    window.sessionStorage.removeItem(STORE_KEY);
    router.push(`/dna/${t}${fromOnboarding ? "?from=onboarding" : ""}`);
  }, [router, fromOnboarding]);

  const start = useCallback(async () => {
    setPhase("starting");
    setSeconds(0);
    try {
      const post = () => apiFetch<{ token: string; question: Question }>("/api/quiz/start", { method: "POST", body: JSON.stringify({ vs }) });
      // One quiet retry when the server stumbles (not when it refuses, e.g. a rate limit).
      const out = await post().catch((e) => (e instanceof ApiError ? Promise.reject(e) : new Promise((r) => window.setTimeout(r, 900)).then(post)));
      window.sessionStorage.setItem(STORE_KEY, out.token);
      setToken(out.token);
      show(out.question);
    } catch (e) {
      fail(e, () => void start());
    }
  }, [vs, show, fail]);

  const continueQuiz = useCallback(async (t: string) => {
    setPhase("starting");
    try {
      const out = await apiFetch<{ status: string; token: string; question: Question | null }>(`/api/quiz/${t}`);
      setToken(out.token);
      if (out.question) show(out.question);
      else finish(out.token);
    } catch {
      // The earlier quiz is gone (expired cookie, deleted): start a new one.
      window.sessionStorage.removeItem(STORE_KEY);
      setResume(null);
      void start();
    }
  }, [show, finish, start]);

  const answer = useCallback(async (choice: Choice) => {
    if (!question || !token || busy.current) return;
    busy.current = true;
    setPicked(choice);
    const last = question.index + 1 >= question.total;
    const ms = Math.round(performance.now() - shownAt.current);
    const send = async () => {
      try {
        // Let the pick register on screen before the pair changes.
        const post = () => apiFetch<{ done: boolean; question?: Question; token?: string }>(`/api/quiz/${token}/answer`, { method: "POST", body: JSON.stringify({ index: question.index, choice, ms }) });
        // One quiet retry: answering twice is harmless, and a dropped request should not cost the person their place.
        const retried = post().catch((e) => (e instanceof ApiError && e.status < 500 && e.status !== 404 ? Promise.reject(e) : new Promise((r) => window.setTimeout(r, 900)).then(post)));
        const [out] = await Promise.all([retried, new Promise((r) => window.setTimeout(r, 260))]);
        busy.current = false;
        if (out.done) finish(out.token ?? token);
        else if (out.question) show(out.question);
      } catch (e) {
        fail(e, () => { busy.current = true; setPhase(last ? "finishing" : "question"); void send(); });
      }
    };
    if (last) setPhase("finishing");
    await send();
  }, [question, token, show, finish, fail]);

  useEffect(() => {
    if (phase !== "question") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "arrowleft" || k === "1") void answer("left");
      else if (k === "arrowright" || k === "2") void answer("right");
      else if (k === "n") void answer("neither");
      else if (k === "s") void answer("skip");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, answer]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-background" data-testid="quiz">
      <header className="flex h-14 shrink-0 items-center justify-between px-5 md:px-8">
        <Link href="/" aria-label="Atelier home"><Wordmark /></Link>
        {phase === "question" && question ? (
          <div className="flex items-center gap-4">
            <p className="eyebrow text-muted-foreground" data-testid="quiz-progress" aria-live="polite">
              <span className="text-ink">{question.index + 1}</span> of {question.total}
            </p>
            <p className="eyebrow tabular-nums text-muted-foreground" data-testid="quiz-timer" aria-label={`Time so far ${clock(seconds)}`}>{clock(seconds)}</p>
          </div>
        ) : (
          <Link href="/" aria-label="Leave the quiz" className="rounded-md p-2 text-muted-foreground hover:text-ink"><X className="size-4" /></Link>
        )}
      </header>
      {phase === "question" && question && (
        <div className="h-px w-full bg-border" role="progressbar" aria-valuemin={0} aria-valuemax={question.total} aria-valuenow={question.index} aria-label="Quiz progress">
          <div className="h-px bg-ink transition-[width] duration-300" style={{ width: `${(question.index / question.total) * 100}%` }} />
        </div>
      )}

      {phase === "intro" && (
        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center gap-10 px-5 pb-12 pt-6 md:grid md:grid-cols-[1fr_1.05fr] md:items-center md:gap-16 md:px-8">
          <div>
            <p className="eyebrow text-muted-foreground">AI with your taste</p>
            <h1 className="mt-5 font-serif text-[52px] leading-[0.98] md:text-[84px]">
              {vs ? <>Two eyes,<br /> one set of pictures.</> : <>What do you<br /> keep choosing?</>}
            </h1>
            <p className="mt-6 max-w-md text-[17px] leading-relaxed text-muted-foreground">
              {vs
                ? <>A friend sent you this{vsName ? <> (their taste came out as <span className="text-ink">{vsName}</span>)</> : null}. Take the same {total} comparisons and see where your tastes meet.</>
                : <>{total} quick comparisons, about a minute. Pick the picture you would rather keep and get a name, a palette and a moodboard for your taste.</>}
            </p>
            {vsUnavailable && <p className="mt-4 max-w-md text-sm text-warning" role="status">That comparison link is no longer available. You can still take the quiz on your own.</p>}
            {!ready ? (
              <p className="mt-8 text-sm text-danger" role="alert">The quiz images are not installed on this server yet.</p>
            ) : (
              <div className="mt-9 flex flex-wrap items-center gap-5">
                <Button size="lg" variant="accent" onClick={() => void start()} data-testid="quiz-start" autoFocus>Start</Button>
                {resume && <button type="button" className="text-[15px] text-ink underline decoration-ink/30 underline-offset-[6px] hover:decoration-ink" onClick={() => void continueQuiz(resume)} data-testid="quiz-resume">Continue where you left off</button>}
              </div>
            )}
            <p className="mt-6 text-[13px] text-muted-foreground">No account needed. Every picture is public domain. <Link href="/credits" className="underline decoration-ink/30 underline-offset-4 hover:text-ink">Credits</Link></p>
          </div>
          <div className="grid grid-cols-2 items-center gap-2 md:gap-3" aria-hidden>
            {[cover.slice(0, 2), cover.slice(2, 4)].map((col, c) => (
              <div key={c} className={cn("flex flex-col gap-2 md:gap-3", c === 1 && "md:pt-16")}>
                {col.map((img, i) => <img key={img.id} src={img.src} alt="" className={cn("w-full rounded-sm object-cover", (c + i) % 2 === 0 ? "aspect-[4/5]" : "aspect-square")} />)}
              </div>
            ))}
          </div>
        </main>
      )}

      {phase === "starting" && (
        <main className="flex flex-1 items-center justify-center" role="status">
          <p className="eyebrow text-muted-foreground">Laying out the first pair</p>
        </main>
      )}

      {phase === "question" && question && (
        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-3 pb-4 pt-4 md:px-8 md:pt-8">
          <h1 className="text-center font-serif text-[26px] leading-tight md:text-[34px]">Which would you rather keep?</h1>
          <div className="mt-4 grid flex-1 grid-rows-2 gap-2 md:mt-8 md:grid-cols-2 md:grid-rows-1 md:gap-5" key={question.index}>
            <Option side="left" image={question.left} picked={picked} onPick={() => void answer("left")} hint="←" />
            <Option side="right" image={question.right} picked={picked} onPick={() => void answer("right")} hint="→" />
          </div>
          <div className="mt-4 flex items-center justify-center gap-2 md:mt-6">
            <Button variant="outline" onClick={() => void answer("neither")} disabled={picked !== null} data-testid="quiz-neither">Neither</Button>
            <Button variant="ghost" onClick={() => void answer("skip")} disabled={picked !== null} data-testid="quiz-skip" className="text-muted-foreground">Skip</Button>
          </div>
          <p className="mt-3 hidden text-center text-[12px] text-muted-foreground md:block">Arrow keys to choose · N for neither · S to skip</p>
          <p className="mt-3 text-center text-[12px] text-muted-foreground md:hidden">Tap, or swipe a picture sideways, to choose it</p>
        </main>
      )}

      {phase === "finishing" && (
        <main className="flex flex-1 flex-col items-center justify-center px-6 text-center" role="status" data-testid="quiz-finishing">
          <p className="eyebrow text-muted-foreground">{clock(seconds)}</p>
          <h1 className="mt-4 font-serif text-[40px] leading-tight md:text-[56px]">Reading your choices</h1>
          <p className="mt-3 max-w-sm text-[15px] text-muted-foreground">Measuring the palette of what you picked and writing it up. This takes a few seconds.</p>
        </main>
      )}

      {phase === "error" && (
        <main className="flex flex-1 flex-col items-center justify-center px-6 text-center" role="alert" data-testid="quiz-error">
          <h1 className="font-serif text-[36px] leading-tight">That did not go through</h1>
          <p className="mt-3 max-w-sm text-[15px] text-muted-foreground">{error === "Too many requests" ? "Too many quizzes from this connection. Wait a few minutes and try again." : `${(error ?? "Something went wrong").replace(/\.$/, "")}.`} Your answers so far are kept.</p>
          <Button className="mt-6" onClick={() => retry.current?.()} data-testid="quiz-retry">Try again</Button>
        </main>
      )}
    </div>
  );
}

function Option({ side, image, picked, onPick, hint }: { side: "left" | "right"; image: PublicImage; picked: Choice | null; onPick: () => void; hint: string }) {
  const [loaded, setLoaded] = useState(false);
  const [drag, setDrag] = useState(0);
  const startX = useRef<number | null>(null);
  const chosen = picked === side;
  const faded = picked !== null && !chosen;
  return (
    <button
      type="button"
      onClick={onPick}
      disabled={picked !== null}
      data-testid={`quiz-${side}`}
      aria-label={`Keep this one: ${image.alt}`}
      onTouchStart={(e) => { startX.current = e.touches[0]?.clientX ?? null; }}
      onTouchMove={(e) => { if (startX.current !== null) setDrag((e.touches[0]?.clientX ?? startX.current) - startX.current); }}
      onTouchEnd={(e) => {
        const far = Math.abs(drag) > 70;
        startX.current = null;
        setDrag(0);
        if (far) { e.preventDefault(); onPick(); }
      }}
      style={drag ? { transform: `translateX(${drag}px) rotate(${drag / 40}deg)` } : undefined}
      className={cn(
        "group relative min-h-0 overflow-hidden rounded-sm bg-surface outline-none transition-[opacity,transform,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-ink",
        chosen && "ring-2 ring-ink",
        faded && "opacity-25",
        !picked && "md:hover:ring-1 md:hover:ring-ink/50",
      )}
    >
      <img
        src={image.small}
        alt={image.alt}
        draggable={false}
        onLoad={() => setLoaded(true)}
        ref={(el) => { if (el?.complete) setLoaded(true); }}
        className={cn("absolute inset-0 h-full w-full object-cover transition-opacity duration-300", loaded ? "opacity-100" : "opacity-0")}
      />
      {!loaded && <span className="absolute inset-0 animate-pulse bg-muted" aria-hidden />}
      <span className="pointer-events-none absolute bottom-3 left-3 hidden rounded-sm bg-background/70 px-2 py-1 font-mono text-[11px] text-ink opacity-0 backdrop-blur transition-opacity group-hover:opacity-100 md:block" aria-hidden>{hint}</span>
    </button>
  );
}
