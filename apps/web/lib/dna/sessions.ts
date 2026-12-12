import "server-only";
/**
 * Quiz sessions (tables quiz_sessions, quiz_answers).
 *
 * A session starts anonymous. Two secrets are involved:
 *  - the share token, in the URL of the result page (/dna/<token>): whoever has the link can read
 *    the result while its visibility is "link";
 *  - the owner secret, in an httpOnly cookie of the browser that took the quiz (stored only as a
 *    hash): it allows answering, changing visibility, deleting and claiming.
 * After signing in, the session is claimed (lib/dna/claim.ts) and the account owns it as well.
 *
 * All access here is by token, checked in code, and read with the service connection: anonymous
 * visitors never touch Row Level Security.
 *
 *   readOwner() / ensureOwner()         the browser's owner secret (ensure sets the cookie)
 *   dnaRateLimit(name, req | ip)        per-IP limits for the public quiz and DNA endpoints
 *   startSession / sessionByToken / isOwner / questionFor / answerQuestion
 *   setVisibility / deleteSession / latestSessionFor
 */
import { cookies, headers } from "next/headers";
import { serviceDb } from "../db";
import { env } from "../env";
import { hashToken, randomToken } from "../crypto";
import { badRequest, forbidden, notFound } from "../http";
import { RateLimitError } from "../rate-limit";
import type { SessionUser } from "../auth/session";
import { QUIZ_LENGTH, nextQuestion, type Answered, type Choice, type Question } from "./adaptive";
import { QUIZ_BY_ID, QUIZ_IMAGES, publicImage, type PublicImage } from "./quiz-set";
import { writeResult, type DnaResult } from "./result";

export const OWNER_COOKIE = "atelier_quiz";
const OWNER_TTL_DAYS = 180;

export const DNA_LIMITS = {
  /** New quiz sessions per IP. */
  start: { limit: 20, windowSeconds: 600 },
  /** Answers, state reads and small writes per IP. */
  answer: { limit: 300, windowSeconds: 60 },
  /** Public result pages and comparison pages per IP. */
  view: { limit: 120, windowSeconds: 60 },
  /** Rendered share cards per IP. */
  card: { limit: 60, windowSeconds: 60 },
  /** Taste code attempts per user: codes must not be guessable by trying. */
  redeem: { limit: 10, windowSeconds: 600 },
} as const;

export async function requestIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

export async function dnaRateLimit(name: keyof typeof DNA_LIMITS, subject?: string): Promise<void> {
  const { limit, windowSeconds } = DNA_LIMITS[name];
  const key = `dna_${name}:${subject ?? (await requestIp())}`;
  const [r] = await serviceDb()<{ ok: boolean }[]>`select hit_rate_limit(${key}, ${limit}, ${windowSeconds}) as ok`;
  if (!r?.ok) throw new RateLimitError(windowSeconds);
}

export async function readOwner(): Promise<string | null> {
  const v = (await cookies()).get(OWNER_COOKIE)?.value;
  return v && /^[A-Za-z0-9_-]{30,80}$/.test(v) ? v : null;
}

/** The browser's owner secret, created on first use. Call from route handlers (it sets a cookie). */
export async function ensureOwner(): Promise<string> {
  const existing = await readOwner();
  if (existing) return existing;
  const secret = randomToken(32);
  (await cookies()).set(OWNER_COOKIE, secret, {
    httpOnly: true,
    sameSite: "lax",
    secure: env().APP_URL.startsWith("https"),
    path: "/",
    maxAge: OWNER_TTL_DAYS * 86400,
  });
  return secret;
}

export type Visibility = "link" | "private" | "off";

export interface QuizSession {
  id: string;
  token: string;
  owner_hash: string;
  user_id: string | null;
  workspace_id: string | null;
  track_id: string | null;
  seed: number;
  status: "active" | "complete";
  visibility: Visibility;
  vs_session_id: string | null;
  compare_token: string | null;
  challenge_token: string | null;
  result: DnaResult | null;
  result_source: "claude" | "local" | null;
  created_at: Date;
  completed_at: Date | null;
  claimed_at: Date | null;
}

const TOKEN_RE = /^[A-Za-z0-9_-]{22,64}$/;
export const validToken = (t: string | null | undefined): t is string => Boolean(t && TOKEN_RE.test(t));

export async function sessionByToken(token: string): Promise<QuizSession | null> {
  if (!validToken(token)) return null;
  const [s] = await serviceDb()<QuizSession[]>`select * from quiz_sessions where token = ${token}`;
  return s ?? null;
}

export async function sessionById(id: string): Promise<QuizSession | null> {
  const [s] = await serviceDb()<QuizSession[]>`select * from quiz_sessions where id = ${id}`;
  return s ?? null;
}

export function isOwner(session: QuizSession, owner: string | null, user?: Pick<SessionUser, "id"> | null): boolean {
  if (user && session.user_id === user.id) return true;
  return Boolean(owner) && session.owner_hash === hashToken(owner!);
}

/** May this visitor read the result? The owner always may; others only while visibility is "link". */
export function canView(session: QuizSession, owner: string | null, user?: Pick<SessionUser, "id"> | null): boolean {
  return isOwner(session, owner, user) || session.visibility === "link";
}

export interface QuestionPayload {
  index: number;
  total: number;
  left: PublicImage;
  right: PublicImage;
  /** Images of the pairs that can come next, to load ahead. */
  preload: string[];
}

interface AnswerRow extends Answered {
  idx: number;
  confidence: number;
}

export async function loadHistory(sessionId: string): Promise<AnswerRow[]> {
  return serviceDb()<AnswerRow[]>`
    select idx, left_id as left, right_id as right, strategy, holdout, predicted, confidence, choice
    from quiz_answers where session_id = ${sessionId} order by idx`;
}

function payload(q: Pick<Question, "index" | "left" | "right">, history: Answered[], seed: number): QuestionPayload {
  const l = QUIZ_BY_ID.get(q.left), r = QUIZ_BY_ID.get(q.right);
  if (!l || !r) throw new Error("quiz image missing from the manifest");
  // Either answer leads to a known next pair: tell the client so it can load those images now.
  const base = { left: q.left, right: q.right, strategy: "explore" as const, holdout: false, predicted: "left" as const };
  const answered = history.filter((h) => h.choice !== null);
  const strategyRow = history.find((h) => h.choice === null);
  const preload = new Set<string>();
  for (const choice of ["left", "right"] as const) {
    const n = nextQuestion(QUIZ_IMAGES, [...answered, { ...base, ...(strategyRow ?? {}), choice }], seed);
    if (n) for (const id of [n.left, n.right]) { const img = QUIZ_BY_ID.get(id); if (img) preload.add(img.small); }
  }
  return { index: q.index, total: QUIZ_LENGTH, left: publicImage(l), right: publicImage(r), preload: [...preload] };
}

async function insertQuestion(sessionId: string, q: Question): Promise<void> {
  await serviceDb()`
    insert into quiz_answers (session_id, idx, left_id, right_id, strategy, holdout, predicted, confidence)
    values (${sessionId}, ${q.index}, ${q.left}, ${q.right}, ${q.strategy}, ${q.holdout}, ${q.predicted}, ${q.confidence})
    on conflict (session_id, idx) do nothing`;
}

export function assertQuizSet(): void {
  if (QUIZ_IMAGES.length < QUIZ_LENGTH * 2) throw new Error("The quiz image set is not installed (public/quiz/manifest.json)");
}

/** Start a quiz. With `vsToken` it is taken against a friend's finished quiz (compare). */
export async function startSession(input: { owner: string; userId?: string | null; vsToken?: string | null }): Promise<{ token: string; question: QuestionPayload }> {
  assertQuizSet();
  let vs: QuizSession | null = null;
  if (input.vsToken) {
    vs = await sessionByToken(input.vsToken);
    if (!vs || vs.status !== "complete" || vs.visibility !== "link") throw notFound("That comparison link is no longer available");
  }
  const token = randomToken(18);
  const seed = Math.floor(Math.random() * 2 ** 31);
  const [s] = await serviceDb()<{ id: string }[]>`
    insert into quiz_sessions (token, owner_hash, user_id, seed, vs_session_id)
    values (${token}, ${hashToken(input.owner)}, ${input.userId ?? null}, ${seed}, ${vs?.id ?? null}) returning id`;
  const q = nextQuestion(QUIZ_IMAGES, [], seed)!;
  await insertQuestion(s!.id, q);
  return { token, question: payload(q, [{ ...q, choice: null }], seed) };
}

/** The open question of an active session, or null when it is complete. */
export async function questionFor(session: QuizSession): Promise<QuestionPayload | null> {
  if (session.status === "complete") return null;
  const history = await loadHistory(session.id);
  const open = history.find((h) => h.choice === null);
  if (!open) return null;
  return payload({ index: open.idx, left: open.left, right: open.right }, history, session.seed);
}

/**
 * Record an answer and move on. Returns the next question, or `done` with the finished result.
 * Answering the same question twice is harmless: the first answer stands.
 */
export async function answerQuestion(input: { session: QuizSession; index: number; choice: Choice; ms?: number | null; user?: SessionUser | null }): Promise<{ done: false; question: QuestionPayload } | { done: true; token: string; claimed: boolean }> {
  const { session } = input;
  const sql = serviceDb();
  if (session.status === "complete") return { done: true, token: session.token, claimed: Boolean(session.claimed_at) };
  await sql`
    update quiz_answers set choice = ${input.choice}, ms = ${input.ms ?? null}, answered_at = now()
    where session_id = ${session.id} and idx = ${input.index} and choice is null`;
  const history = await loadHistory(session.id);
  const open = history.find((h) => h.choice === null);
  if (open) return { done: false, question: payload({ index: open.idx, left: open.left, right: open.right }, history, session.seed) };
  if (history.length === 0) throw badRequest("This quiz has no questions yet");
  const next = nextQuestion(QUIZ_IMAGES, history, session.seed);
  if (next) {
    await insertQuestion(session.id, next);
    return { done: false, question: payload(next, [...history, { ...next, choice: null }], session.seed) };
  }
  const result = await writeResult(history, session.seed);
  const done = await sql<{ id: string }[]>`
    update quiz_sessions set status = 'complete', result = ${sql.json(result as never)}, result_source = ${result.source}, completed_at = now(),
      compare_token = case when vs_session_id is not null then ${randomToken(18)} else null end
    where id = ${session.id} and status = 'active' returning id`;
  let claimed = false;
  const userId = input.user?.id ?? session.user_id;
  if (done.length && userId) {
    const { claimSession } = await import("./claim");
    claimed = await claimSession({ sessionId: session.id, userId }).then(() => true, (e) => { console.warn("[dna] claim after quiz failed:", e instanceof Error ? e.message : e); return false; });
  }
  return { done: true, token: session.token, claimed };
}

export async function setVisibility(session: QuizSession, visibility: Visibility): Promise<void> {
  await serviceDb()`update quiz_sessions set visibility = ${visibility} where id = ${session.id}`;
}

/** Delete a result with its answers, guesses and comparisons made against it. The taste profile it seeded stays (it is the account's). */
export async function deleteSession(session: QuizSession): Promise<void> {
  await serviceDb()`delete from quiz_sessions where id = ${session.id}`;
}

export function assertOwner(session: QuizSession | null, owner: string | null, user?: Pick<SessionUser, "id"> | null): asserts session is QuizSession {
  if (!session) throw notFound("Result not found");
  if (!isOwner(session, owner, user)) throw forbidden("Only the person who took this quiz can do that");
}

/** The newest finished result this browser or account owns. */
export async function latestSessionFor(owner: string | null, userId?: string | null): Promise<QuizSession | null> {
  if (!owner && !userId) return null;
  const [s] = await serviceDb()<QuizSession[]>`
    select * from quiz_sessions
    where status = 'complete' and (${userId ?? null}::uuid is not null and user_id = ${userId ?? null}::uuid or owner_hash = ${owner ? hashToken(owner) : ""})
    order by completed_at desc limit 1`;
  return s ?? null;
}
