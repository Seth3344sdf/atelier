/**
 * Quiz and Taste DNA against the test database: an anonymous session from start to result,
 * claiming it into a personal taste profile, comparisons, the guessing game, taste codes and the
 * recap. Runs with the local LLM, so it costs nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serviceDb } from "@/lib/db";
import { hashToken, randomToken } from "@/lib/crypto";
import { QUIZ_LENGTH } from "@/lib/dna/adaptive";
import { answerQuestion, canView, deleteSession, isOwner, loadHistory, sessionByToken, setVisibility, startSession, type QuizSession } from "@/lib/dna/sessions";
import { claimSession, personalTrack } from "@/lib/dna/claim";
import { challengeByToken, comparisonByToken, comparisonsFor, guessRoundsFor, setChallenge, submitGuesses } from "@/lib/dna/social";
import { createCode, listCodes, normaliseCode, newCode, redeemCode, revokeCode } from "@/lib/dna/codes";
import { recapFor } from "@/lib/dna/recap";
import { recapCards } from "@/lib/dna/recap-cards";
import { parsePeriod } from "@/lib/dna/recap-logic";
import { makeCost, makePrompt } from "@/lib/dna/make";
import { QUIZ_BY_ID } from "@/lib/dna/quiz-set";
import { activeTaste } from "@/lib/taste/repo";
import { predictionAccuracy } from "@/lib/taste/accuracy";
import { defaultTrack, listTracks } from "@/lib/taste/tracks";
import { planGeneration } from "@/lib/generation";
import { generateRequestSchema } from "@atelier/shared";

process.env.LLM_PROVIDER = "local";
process.env.IMAGE_PROVIDER = "local";

const sql = () => serviceDb();
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
const users: string[] = [];
const sessions: string[] = [];

async function user(tag: string): Promise<{ id: string; ws: string }> {
  const [u] = await sql()<{ id: string }[]>`insert into auth.users (email) values (${`dna-${tag}-${stamp}@example.com`}) returning id`;
  users.push(u!.id);
  const [w] = await sql()<{ workspace_id: string }[]>`select workspace_id from workspace_members where user_id = ${u!.id} and role = 'owner'`;
  return { id: u!.id, ws: w!.workspace_id };
}

/** Take a whole quiz, preferring one end of an axis. */
async function take(owner: string, prefer: (id: string) => number, opts: { vsToken?: string; userId?: string } = {}): Promise<QuizSession> {
  const started = await startSession({ owner, vsToken: opts.vsToken ?? null, userId: opts.userId ?? null });
  let q = started.question;
  for (let guard = 0; guard < 40; guard++) {
    const session = (await sessionByToken(started.token))!;
    const choice = prefer(q.left.id) >= prefer(q.right.id) ? "left" : "right";
    const out = await answerQuestion({ session, index: q.index, choice, ms: 900 });
    if (out.done) break;
    q = out.question;
  }
  const done = (await sessionByToken(started.token))!;
  sessions.push(done.id);
  return done;
}
const axis = (a: "ornament" | "era" | "chroma", sign: number) => (id: string) => sign * (QUIZ_BY_ID.get(id)?.axes[a] ?? 0);

let alice: { id: string; ws: string };
let bob: { id: string; ws: string };
const aliceOwner = randomToken(32);
const bobOwner = randomToken(32);
let a: QuizSession;

beforeAll(async () => {
  alice = await user("alice");
  bob = await user("bob");
});

afterAll(async () => {
  await sql()`delete from quiz_sessions where id = any(${sessions}::uuid[])`;
  await sql()`delete from workspaces where owner_id = any(${users}::uuid[])`;
  await sql()`delete from auth.users where id = any(${users}::uuid[])`;
});

describe("an anonymous quiz (B9, A1, A2)", () => {
  it("runs from the first pair to a stored result without an account", async () => {
    const started = await startSession({ owner: aliceOwner });
    expect(started.token.length).toBeGreaterThanOrEqual(22);
    expect(started.question.index).toBe(0);
    expect(started.question.total).toBe(QUIZ_LENGTH);
    expect(started.question.preload.length).toBeGreaterThan(0);
    expect(JSON.stringify(started.question)).not.toMatch(/predicted|holdout|strategy/); // the guess is never sent to the browser
    const s = (await sessionByToken(started.token))!;
    sessions.push(s.id);
    expect(s.user_id).toBeNull();
    expect(s.owner_hash).toBe(hashToken(aliceOwner));
    expect(s.owner_hash).not.toContain(aliceOwner);
    // Answering twice is harmless: the first answer stands and the same next question comes back.
    const first = await answerQuestion({ session: s, index: 0, choice: "left" });
    const again = await answerQuestion({ session: s, index: 0, choice: "right" });
    expect(first.done).toBe(false);
    expect(again).toEqual(first);
    const h = await loadHistory(s.id);
    expect(h[0]!.choice).toBe("left");
    expect(h).toHaveLength(2);
    expect(h[1]!.choice).toBeNull();
  });

  it("stores a complete result with a local write-up when Claude is not configured", async () => {
    a = await take(aliceOwner, axis("ornament", -1));
    expect(a.status).toBe("complete");
    const r = a.result!;
    expect(a.result_source).toBe("local");
    expect(r.source).toBe("local");
    expect(r.name.split(" ").length).toBeGreaterThanOrEqual(2);
    expect(r.description.split(/\s+/).length).toBeGreaterThanOrEqual(60);
    expect(r.palette.length).toBeGreaterThanOrEqual(5);
    expect(r.moodboard.length).toBeGreaterThanOrEqual(6);
    expect(r.bars).toHaveLength(7);
    expect(r.scores.find((s) => s.axis === "ornament")!.value).toBeLessThan(0);
    expect(r.accuracy.total).toBe(4);
    const h = await loadHistory(a.id);
    expect(h).toHaveLength(QUIZ_LENGTH);
    expect(new Set(h.flatMap((x) => [x.left, x.right])).size).toBe(QUIZ_LENGTH * 2);
    expect(h.filter((x) => x.holdout)).toHaveLength(4);
  });

  it("is readable by link, owned only by the browser that took it, and respects visibility", async () => {
    expect(isOwner(a, aliceOwner)).toBe(true);
    expect(isOwner(a, bobOwner)).toBe(false);
    expect(isOwner(a, null)).toBe(false);
    expect(canView(a, null)).toBe(true);
    await setVisibility(a, "private");
    let s = (await sessionByToken(a.token))!;
    expect(canView(s, bobOwner)).toBe(false);
    expect(canView(s, aliceOwner)).toBe(true);
    await setVisibility(a, "off");
    s = (await sessionByToken(a.token))!;
    expect(canView(s, null)).toBe(false);
    await setVisibility(a, "link");
    expect(await sessionByToken("nope")).toBeNull();
    expect(await sessionByToken(`${a.token}x`)).toBeNull();
  });
});

describe("claiming after sign-up (B9)", () => {
  it("seeds a personal taste profile, signals from learning pairs and predictions from held-out pairs only", async () => {
    const out = await claimSession({ sessionId: a.id, userId: alice.id });
    expect(out.already).toBe(false);
    expect(out.workspaceId).toBe(alice.ws);
    const track = (await personalTrack(alice.id, alice.ws, false))!;
    expect(track.id).toBe(out.trackId);
    expect(track.kind).toBe("personal");
    expect(track.owner_user_id).toBe(alice.id);

    const taste = (await activeTaste(alice.ws, null, track.id))!;
    expect(taste.source).toBe("seed");
    expect(taste.style_brief).toContain(a.result!.name);
    expect(taste.palette.length).toBeGreaterThanOrEqual(5);
    expect(taste.reference_asset_ids).toEqual([]);
    expect(taste.dimensions?.color.rules.length).toBeGreaterThan(0);
    // The brand profile is untouched: personal taste and brand identity stay separate.
    expect(await activeTaste(alice.ws)).toBeNull();

    const h = await loadHistory(a.id);
    const learning = h.filter((x) => !x.holdout);
    const signals = await sql()<{ kind: string; meta: { index: number; image: string } }[]>`select kind, meta from taste_signals where track_id = ${track.id} and source = 'quiz'`;
    expect(signals).toHaveLength(learning.length * 2);
    expect(signals.filter((s) => s.kind === "quiz_pick")).toHaveLength(learning.length);
    expect(signals.filter((s) => s.kind === "quiz_reject")).toHaveLength(learning.length);
    const holdoutIdx = new Set(h.filter((x) => x.holdout).map((x) => x.idx));
    expect(signals.some((s) => holdoutIdx.has(s.meta.index))).toBe(false);

    const preds = await sql()<{ subject_id: string; correct: boolean | null; meta: { holdout: boolean } }[]>`select subject_id, correct, meta from taste_predictions where track_id = ${track.id} and context = 'quiz_pair'`;
    expect(preds).toHaveLength(4);
    expect(preds.every((p) => p.meta.holdout && p.correct !== null)).toBe(true);
    const acc = await predictionAccuracy(alice.ws, track.id);
    expect(acc.resolved).toBe(4);
    expect(acc.correct).toBe(a.result!.accuracy.correct);

    const s = (await sessionByToken(a.token))!;
    expect(s.user_id).toBe(alice.id);
    expect(s.track_id).toBe(track.id);
    expect(isOwner(s, null, { id: alice.id })).toBe(true);
    expect(isOwner(s, null, { id: bob.id })).toBe(false);
  });

  it("is idempotent, and nobody else can claim it", async () => {
    const again = await claimSession({ sessionId: a.id, userId: alice.id });
    expect(again.already).toBe(true);
    const [n] = await sql()<{ n: number }[]>`select count(*)::int as n from taste_signals where workspace_id = ${alice.ws} and source = 'quiz'`;
    expect(n!.n).toBe(20);
    await expect(claimSession({ sessionId: a.id, userId: bob.id })).rejects.toThrow(/not found/i);
  });

  it("generation can use the personal profile, and only for its owner", async () => {
    const track = (await personalTrack(alice.id, alice.ws, false))!;
    const req = generateRequestSchema.parse({ workspace_id: alice.ws, mode: "generate", prompt: makePrompt("A room in this taste.", "by the sea"), quality: "draft", num_outputs: 4, taste_track_id: track.id });
    const plan = await planGeneration(req, alice.id);
    expect(plan.trackId).toBe(track.id);
    expect(plan.credits).toBe(2);
    expect(plan.assembled.finalPrompt).toContain("by the sea");
    expect(makeCost("home")).toBe(2);
    expect(makeCost("identity")).toBe(2);
    await sql()`insert into workspace_members (workspace_id, user_id, role) values (${alice.ws}, ${bob.id}, 'editor')`;
    await expect(planGeneration(req, bob.id)).rejects.toThrow(/not found/i);
    await sql()`delete from workspace_members where workspace_id = ${alice.ws} and user_id = ${bob.id}`;
  });

  it("a quiz taken while signed in is claimed as it finishes", async () => {
    const started = await startSession({ owner: bobOwner, userId: bob.id });
    let q = started.question;
    let claimed = false;
    for (let i = 0; i < 40; i++) {
      const out = await answerQuestion({ session: (await sessionByToken(started.token))!, index: q.index, choice: i % 5 === 4 ? "skip" : "right" });
      if (out.done) { claimed = out.claimed; break; }
      q = out.question;
    }
    const s = (await sessionByToken(started.token))!;
    sessions.push(s.id);
    expect(claimed).toBe(true);
    expect(s.track_id).not.toBeNull();
    expect((await personalTrack(bob.id, bob.ws, false))?.id).toBe(s.track_id);
  });
});

describe("compare with a friend (B10, B11)", () => {
  it("gives both a comparison page once the friend finishes, and removes it when either goes private", async () => {
    const friendOwner = randomToken(32);
    const b = await take(friendOwner, axis("ornament", 1), { vsToken: a.token });
    expect(b.vs_session_id).toBe(a.id);
    expect(b.compare_token).not.toBeNull();
    const view = (await comparisonByToken(b.compare_token!))!;
    expect(view.host.name).toBe(a.result!.name);
    expect(view.guest.name).toBe(b.result!.name);
    // The two differ on ornament only and the questions are drawn at random, so the figure moves a few
    // points between runs (55 to 61 seen). Identical answers score 100; the exact arithmetic is in dna-profile.test.ts.
    expect(view.compatibility.percent).toBeLessThan(75);
    expect(view.compatibility.differ.some((d) => d.axis === "ornament")).toBe(true);
    expect(view.compatibility.summary.length).toBeGreaterThan(10);
    expect(view.telling).not.toBeNull();
    expect((await comparisonsFor(a.id)).map((c) => c.compare_token)).toContain(b.compare_token);

    await setVisibility(a, "private");
    expect(await comparisonByToken(b.compare_token!)).toBeNull();
    await expect(startSession({ owner: friendOwner, vsToken: a.token })).rejects.toThrow(/no longer available/);
    await setVisibility(a, "link");
    expect(await comparisonByToken(b.compare_token!)).not.toBeNull();
    expect(await comparisonByToken(a.token)).toBeNull();
  });
});

describe("guess my picks (B12)", () => {
  it("exists only when the owner creates it, hides the answers, scores and reveals", async () => {
    expect(await challengeByToken(a.token)).toBeNull();
    const token = (await setChallenge((await sessionByToken(a.token))!, true))!;
    const view = (await challengeByToken(token))!;
    expect(view.pairs).toHaveLength(10);
    expect(JSON.stringify(view)).not.toMatch(/choice|actual|predicted/);
    const h = await loadHistory(a.id);
    const truth = new Map(h.map((x) => [x.idx, x.choice]));
    // Right on the first six pairs, wrong on the rest.
    const guesses = view.pairs.map((p, i) => ({ idx: p.idx, guess: (i < 6 ? truth.get(p.idx) : truth.get(p.idx) === "left" ? "right" : "left") as "left" | "right" }));
    const out = await submitGuesses({ challengeToken: token, guesser: randomToken(32), guesses });
    expect(out).toMatchObject({ score: 6, total: 10 });
    expect(out.reveals.filter((r) => r.correct)).toHaveLength(6);
    expect(await guessRoundsFor(a.id)).toMatchObject([{ score: 6, total: 10 }]);
    await expect(submitGuesses({ challengeToken: token, guesser: "x", guesses: guesses.slice(0, 3) })).rejects.toThrow(/every pair/);
    await setChallenge((await sessionByToken(a.token))!, false);
    expect(await challengeByToken(token)).toBeNull();
    await expect(submitGuesses({ challengeToken: token, guesser: "x", guesses })).rejects.toThrow(/no longer available/);
  });
});

describe("taste codes (B20)", () => {
  it("copies rules but never images into a new profile, and can be revoked with the copies removed", async () => {
    const source = (await personalTrack(alice.id, alice.ws, false))!;
    // Give the source version things that must NOT travel: reference images and an embedding.
    const [asset] = await sql()<{ id: string }[]>`insert into assets (workspace_id, created_by, origin, storage_path, license) values (${alice.ws}, ${alice.id}, 'upload', ${`dna/${stamp}.png`}, 'owned') returning id`;
    await sql()`update taste_profiles set reference_asset_ids = ${[asset!.id]}, grammar = '{"exemplars":["secret"]}'::jsonb where track_id = ${source.id} and track_active`;

    const { code, id } = await createCode({ userId: alice.id, workspaceId: alice.ws, trackId: source.id, label: "Alice", expiresInDays: 30 });
    expect(code).toMatch(/^ATL-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const [stored] = await sql()<{ code_hash: string; code_hint: string }[]>`select code_hash, code_hint from taste_codes where id = ${id}`;
    expect(stored!.code_hash).not.toContain(normaliseCode(code));
    expect(stored!.code_hint).toBe(code.slice(-4));
    expect((await listCodes(alice.id, alice.ws))[0]).toMatchObject({ id, label: "Alice", redemptions: 0 });

    await expect(redeemCode({ userId: alice.id, workspaceId: alice.ws, code })).rejects.toThrow(/already here/);
    await expect(redeemCode({ userId: bob.id, workspaceId: bob.ws, code: newCode() })).rejects.toThrow(/not valid/);
    const out = await redeemCode({ userId: bob.id, workspaceId: bob.ws, code: code.toLowerCase().replace(/-/g, " ") });
    expect(out.name).toBe("From Alice");
    const copy = (await activeTaste(bob.ws, null, out.trackId))!;
    const original = (await activeTaste(alice.ws, null, source.id))!;
    expect(copy.style_brief).toBe(original.style_brief);
    expect(copy.palette).toEqual(original.palette);
    expect(copy.dimensions?.color.rules).toEqual(original.dimensions?.color.rules);
    expect(copy.reference_asset_ids).toEqual([]);
    expect(copy.centroid).toBeNull();
    expect(copy.grammar).toBeNull();
    expect(copy.change_note).toMatch(/from Alice.*no images/i);
    const track = (await listTracks(bob.id, bob.ws)).find((t) => t.id === out.trackId)!;
    expect(track.kind).toBe("professional");
    const [n] = await sql()<{ n: number }[]>`select count(*)::int as n from assets where workspace_id = ${bob.ws}`;
    expect(n!.n).toBe(0);
    await expect(redeemCode({ userId: bob.id, workspaceId: bob.ws, code })).rejects.toThrow(/already applied/);
    expect((await listCodes(alice.id, alice.ws))[0]!.redemptions).toBe(1);
    // Bob cannot see or revoke Alice's code.
    expect(await listCodes(bob.id, alice.ws)).toEqual([]);
    await expect(revokeCode({ userId: bob.id, workspaceId: alice.ws, codeId: id, removeCopies: true })).rejects.toThrow(/not found/i);

    const revoked = await revokeCode({ userId: alice.id, workspaceId: alice.ws, codeId: id, removeCopies: true });
    expect(revoked.removed).toBe(1);
    expect((await listTracks(bob.id, bob.ws)).some((t) => t.id === out.trackId)).toBe(false);
    expect((await defaultTrack(bob.ws)).is_default).toBe(true);
    const carol = await user("carol");
    await expect(redeemCode({ userId: carol.id, workspaceId: carol.ws, code })).rejects.toThrow(/not valid/);
  });

  it("refuses expired codes and profiles with nothing to share", async () => {
    const source = (await personalTrack(alice.id, alice.ws, false))!;
    const { code, id } = await createCode({ userId: alice.id, workspaceId: alice.ws, trackId: source.id, label: "Alice" });
    await sql()`update taste_codes set expires_at = now() - interval '1 minute' where id = ${id}`;
    await expect(redeemCode({ userId: bob.id, workspaceId: bob.ws, code })).rejects.toThrow(/not valid/);
    const empty = await defaultTrack(alice.ws);
    await expect(createCode({ userId: alice.id, workspaceId: alice.ws, trackId: empty.id, label: "Alice" })).rejects.toThrow(/nothing to share/);
  });
});

describe("recap (B17, B18)", () => {
  it("counts the month from the workspace's own data and keeps saved web images off the card", async () => {
    const dave = await user("dave");
    const now = new Date();
    const month = parsePeriod(`${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`)!;
    const empty = await recapFor(dave.id, dave.ws, month);
    expect(empty.enough).toBe(false);
    const row = (origin: string, license: string, hex: string, n: number) => sql()`
      insert into assets (workspace_id, created_by, origin, storage_path, license, palette, tags)
      select ${dave.ws}, ${dave.id}, ${origin}, 'dna-recap/' || g || ${`-${origin}-${stamp}.png`}, ${license}, ${sql().json([{ hex, proportion: 1 }] as never)}, '{chair,oak}'
      from generate_series(1, ${n}) g`;
    await row("extension", "third_party_saved", "#ff0000", 4);
    await row("upload", "owned", "#0000ff", 3);
    await row("generated", "generated", "#00aa00", 2);
    const [g] = await sql()<{ id: string }[]>`select id from assets where workspace_id = ${dave.ws} and origin = 'generated' limit 1`;
    await sql()`insert into taste_feedback (workspace_id, asset_id, user_id, rating) values (${dave.ws}, ${g!.id}, ${dave.id}, 'approved'), (${dave.ws}, ${g!.id}, ${dave.id}, 'rejected')`;
    const r = await recapFor(dave.id, dave.ws, month);
    expect(r.enough).toBe(true);
    expect(r.counts).toMatchObject({ saved: 4, uploaded: 3, made: 2, approved: 1, rejected: 1 });
    expect(r.colours.map((c) => c.hex)).toContain("#ff0000"); // the private page uses everything
    expect(r.card.colours.map((c) => c.hex)).not.toContain("#ff0000"); // the card does not
    expect(r.card.excluded).toBe(4);
    expect(r.card.assets.length).toBeGreaterThan(0);
    const allowed = await sql()<{ id: string }[]>`select id from assets where workspace_id = ${dave.ws} and license in ('owned','generated')`;
    for (const x of r.card.assets) expect(allowed.map((y) => y.id)).toContain(x.id);
    expect(r.card.assets[0]!.id).toBe(g!.id); // the approved image leads
    expect(r.topTags[0]).toMatchObject({ tag: "chair", n: 9 });
    expect(recapCards(r, "Dave Co")).toHaveLength(1);
    const year = await recapFor(dave.id, dave.ws, parsePeriod(String(now.getUTCFullYear()))!);
    const cards = recapCards(year, "Dave Co", "Quiet Grid");
    expect(cards.length).toBeGreaterThanOrEqual(5);
    expect(cards.length).toBeLessThanOrEqual(6);
    expect(cards.at(-1)!.title).toBe("Quiet Grid");
    expect(year.busiest).toBe(month.key);
    // Another workspace's member sees nothing of it (Row Level Security).
    const other = await recapFor(bob.id, dave.ws, month);
    expect(other.counts.saved + other.counts.uploaded + other.counts.made).toBe(0);
  });
});

describe("deleting a result (B19)", () => {
  it("removes the session, its answers and guesses, and leaves the personal profile", async () => {
    const before = (await personalTrack(alice.id, alice.ws, false))!;
    await deleteSession(a);
    expect(await sessionByToken(a.token)).toBeNull();
    const [n] = await sql()<{ n: number }[]>`select (select count(*) from quiz_answers where session_id = ${a.id})::int + (select count(*) from quiz_guess_rounds where target_session_id = ${a.id})::int as n`;
    expect(n!.n).toBe(0);
    expect((await personalTrack(alice.id, alice.ws, false))?.id).toBe(before.id);
  });
});
