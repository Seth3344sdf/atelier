import "server-only";
/**
 * The parts of Taste DNA that involve a second person. Both are opt-in by taking part, use only
 * the quiz's own images and derived numbers, and stop working when either result is switched off
 * or deleted.
 *
 *   Compare (B10, B11)   A shares /quiz?vs=<A's token>. When B finishes, B's session gets a
 *                        compare token: /dna/vs/<compare token> shows both profiles side by side.
 *   Guess my picks (B12) The owner creates a challenge link (/dna/guess/<challenge token>). A
 *                        friend sees the owner's pairs and guesses which image they kept.
 */
import { serviceDb } from "../db";
import { hashToken, randomToken } from "../crypto";
import { badRequest, notFound } from "../http";
import type { Side } from "./adaptive";
import { AXIS_INFO } from "./axes";
import { compatibility, tellingPair, type Compatibility } from "./profile";
import { QUIZ_BY_ID, publicImage, publicImages, type PublicImage } from "./quiz-set";
import type { DnaResult } from "./result";
import { loadHistory, sessionById, validToken, type QuizSession } from "./sessions";

export interface ComparisonView {
  /** The person who took the quiz from the link. */
  guest: { name: string; token: string; result: DnaResult; images: PublicImage[] };
  /** The person who shared the link. */
  host: { name: string; token: string; result: DnaResult; images: PublicImage[] };
  compatibility: Compatibility;
  telling: { axisName: string; kind: "differ" | "agree"; guest: PublicImage; host: PublicImage; guestLabel: string; hostLabel: string } | null;
}

const shareable = (s: QuizSession | null): s is QuizSession & { result: DnaResult } => Boolean(s && s.status === "complete" && s.result && s.visibility === "link");

export async function comparisonByToken(compareToken: string): Promise<ComparisonView | null> {
  if (!validToken(compareToken)) return null;
  const [guest] = await serviceDb()<QuizSession[]>`select * from quiz_sessions where compare_token = ${compareToken}`;
  if (!shareable(guest) || !guest.vs_session_id) return null;
  const host = await sessionById(guest.vs_session_id);
  if (!shareable(host)) return null;
  const c = compatibility(guest.result.scores, host.result.scores);
  const picked = (r: DnaResult) => r.picked.flatMap((id) => QUIZ_BY_ID.get(id) ?? []);
  const t = tellingPair(c, picked(guest.result), picked(host.result));
  const label = (value: number, axis: keyof typeof AXIS_INFO) => (value >= 0 ? AXIS_INFO[axis].high : AXIS_INFO[axis].low).label;
  return {
    guest: { name: guest.result.name, token: guest.token, result: guest.result, images: publicImages(guest.result.moodboard.slice(0, 3)) },
    host: { name: host.result.name, token: host.token, result: host.result, images: publicImages(host.result.moodboard.slice(0, 3)) },
    compatibility: c,
    telling: t
      ? { axisName: AXIS_INFO[t.axis].name, kind: t.kind, guest: publicImage(t.a), host: publicImage(t.b), guestLabel: label(t.a.axes[t.axis], t.axis), hostLabel: label(t.b.axes[t.axis], t.axis) }
      : null,
  };
}

/** Finished comparisons taken against a session: shown to its owner. */
export async function comparisonsFor(sessionId: string): Promise<{ compare_token: string; name: string; completed_at: Date }[]> {
  const rows = await serviceDb()<{ compare_token: string; result: DnaResult; completed_at: Date }[]>`
    select compare_token, result, completed_at from quiz_sessions
    where vs_session_id = ${sessionId} and status = 'complete' and visibility = 'link' and compare_token is not null
    order by completed_at desc limit 20`;
  return rows.map((r) => ({ compare_token: r.compare_token, name: r.result.name, completed_at: r.completed_at }));
}

// ---------------------------------------------------------------------------
// Guess my picks
// ---------------------------------------------------------------------------
export const CHALLENGE_PAIRS = 10;

export async function setChallenge(session: QuizSession, on: boolean): Promise<string | null> {
  if (on && session.status !== "complete") throw badRequest("Finish the quiz first");
  const token = on ? session.challenge_token ?? randomToken(18) : null;
  await serviceDb()`update quiz_sessions set challenge_token = ${token} where id = ${session.id}`;
  return token;
}

async function challengeTarget(challengeToken: string): Promise<QuizSession | null> {
  if (!validToken(challengeToken)) return null;
  const [s] = await serviceDb()<QuizSession[]>`select * from quiz_sessions where challenge_token = ${challengeToken}`;
  return s && s.status === "complete" && s.visibility !== "off" ? s : null;
}

async function challengePairs(session: QuizSession): Promise<{ idx: number; left: string; right: string; choice: Side }[]> {
  const history = await loadHistory(session.id);
  return history
    .filter((h): h is typeof h & { choice: Side } => h.choice === "left" || h.choice === "right")
    .slice(0, CHALLENGE_PAIRS)
    .map((h) => ({ idx: h.idx, left: h.left, right: h.right, choice: h.choice }));
}

export interface ChallengeView {
  name: string;
  pairs: { idx: number; left: PublicImage; right: PublicImage }[];
}

/** What a guesser sees: the pairs, without the answers. */
export async function challengeByToken(challengeToken: string): Promise<ChallengeView | null> {
  const target = await challengeTarget(challengeToken);
  if (!target?.result) return null;
  const pairs = await challengePairs(target);
  return {
    name: target.result.name,
    pairs: pairs.flatMap((p) => { const l = QUIZ_BY_ID.get(p.left), r = QUIZ_BY_ID.get(p.right); return l && r ? [{ idx: p.idx, left: publicImage(l), right: publicImage(r) }] : []; }),
  };
}

export interface GuessOutcome {
  score: number;
  total: number;
  reveals: { idx: number; guess: Side; actual: Side; correct: boolean }[];
}

/** Score a friend's guesses and keep the round so the owner can see how they did. */
export async function submitGuesses(input: { challengeToken: string; guesser: string; guesses: { idx: number; guess: Side }[] }): Promise<GuessOutcome> {
  const target = await challengeTarget(input.challengeToken);
  if (!target) throw notFound("This challenge is no longer available");
  const pairs = await challengePairs(target);
  const byIdx = new Map(input.guesses.map((g) => [g.idx, g.guess]));
  if (pairs.some((p) => !byIdx.has(p.idx))) throw badRequest("Guess every pair first");
  const reveals = pairs.map((p) => { const guess = byIdx.get(p.idx)!; return { idx: p.idx, guess, actual: p.choice, correct: guess === p.choice }; });
  const score = reveals.filter((r) => r.correct).length;
  const sql = serviceDb();
  await sql`
    insert into quiz_guess_rounds (token, target_session_id, guesser_hash, guesses, score, total, completed_at)
    values (${randomToken(18)}, ${target.id}, ${hashToken(input.guesser)}, ${sql.json(reveals.map((r) => ({ idx: r.idx, guess: r.guess })) as never)}, ${score}, ${reveals.length}, now())`;
  return { score, total: reveals.length, reveals };
}

export async function guessRoundsFor(sessionId: string): Promise<{ score: number; total: number; completed_at: Date }[]> {
  return serviceDb()<{ score: number; total: number; completed_at: Date }[]>`
    select score, total, completed_at from quiz_guess_rounds where target_session_id = ${sessionId} and completed_at is not null
    order by completed_at desc limit 20`;
}
