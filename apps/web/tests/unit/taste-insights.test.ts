/**
 * Taste advanced against the test database: draft-pick predictions and their record, per-person
 * models, excluded interactions, configurable weights, drift, conflicts, the timeline, comparing
 * and blending tracks, attributes and corrections, translations, explanations.
 * Runs with the local LLM (no key in the test environment), so it costs nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asUser, serviceDb, toVector } from "@/lib/db";
import { createTrack, defaultTrack, getTrack } from "@/lib/taste/tracks";
import { signalScores } from "@/lib/taste/signals";
import { predictionAccuracy, recordPrediction, resolvePrediction } from "@/lib/taste/accuracy";
import { editTasteRule } from "@/lib/taste/rebuild";
import { activeTaste } from "@/lib/taste/repo";
import { loadEvidence, loadImages, modelFor } from "@/lib/taste/advanced-data";
import { DRAFT_PICK, predictDraftPick, storedDraftPrediction } from "@/lib/taste/predict";
import { predictChoice } from "@/lib/taste/preference-model";
import {
  attributesFor, blendTracks, compareTracks, compareVersions, correctAttribute, decideDrift, explainFit, listSignals, modelOverview, recommend,
  recommendationFeedback, resolveConflict, setSignalExcluded, trackConflicts, trackDrift, trackTimeline, translateTrack, updateTrackSettings,
} from "@/lib/taste/insights";
import { dimensionsOf } from "@/lib/taste/dimensions";
import { assemblePrompt } from "@/lib/taste/prompt";

process.env.LLM_PROVIDER = "local";

const sql = () => serviceDb();
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
const users: string[] = [];
const workspaces: string[] = [];
const WARM = ["#c9632b", "#e0a060", "#f2d9b0"];
const COOL = ["#1f4e79", "#5b8db8", "#cfe0ee"];
const emb = (warm: boolean) => toVector(Array.from({ length: 768 }, (_, i) => (i === 0 ? (warm ? 1 : 0.1) : i === 1 ? (warm ? 0.1 : 1) : 0.01)));

async function makeUser(tag: string) {
  const [u] = await sql()<{ id: string }[]>`insert into auth.users (email) values (${`taste-adv-${tag}-${stamp}@test.local`}) returning id`;
  const [w] = await sql()<{ id: string }[]>`select id from workspaces where owner_id = ${u!.id}`;
  users.push(u!.id);
  workspaces.push(w!.id);
  return { id: u!.id, wsId: w!.id };
}

let n = 0;
async function addAsset(wsId: string, userId: string, o: { warm?: boolean; origin?: string; generationId?: string; brand?: number; subjects?: string[] } = {}) {
  const warm = o.warm ?? true;
  const analysis = {
    caption: warm ? "a warm still life" : "a cool night scene", composition: "centred subject", lighting: warm ? "soft window light" : "hard direct flash",
    mood: warm ? ["calm"] : ["energetic"], subjects: o.subjects ?? ["bottle"], typography_observed: null, style_keywords: warm ? ["matte", "linen"] : ["glossy", "chrome"],
    camera: "50mm", background: "plain", quality_notes: "", tags: [], subject_bbox: null,
  };
  const origin = o.origin ?? "upload";
  const palette = (warm ? WARM : COOL).map((hex, i) => ({ hex, proportion: [0.5, 0.3, 0.2][i] }));
  const [a] = await sql()<{ id: string }[]>`
    insert into assets (workspace_id, created_by, origin, storage_path, license, analysis, palette, generation_id, embedding, brand_match, processing)
    values (${wsId}, ${userId}, ${origin}, ${`ta/${stamp}/${n++}.png`}, ${origin === "generated" ? "generated" : "third_party_saved"},
      ${sql().json(analysis as never)}, ${sql().json(palette as never)}, ${o.generationId ?? null}, ${emb(warm)}::vector, ${o.brand ?? null},
      ${sql().json({ analyze_model: "local" } as never)})
    returning id`;
  return a!.id;
}

const DIMS = {
  color: { summary: "", rules: ["Lead with burnt orange"] },
  lighting: { summary: "", rules: ["Soft window light from one side"] },
  composition: { summary: "", rules: ["Centre the subject"] },
  typography: { summary: "", rules: [] },
  texture: { summary: "", rules: ["Matte linen and paper surfaces"] },
  emotion: { summary: "", rules: ["Should feel calm"] },
  source: "local",
};

async function seedProfile(wsId: string, trackId: string) {
  const palette = WARM.map((hex, i) => ({ hex, role: i === 0 ? "primary" : i === 2 ? "accent" : "secondary", weight: 0.33 }));
  const [p] = await sql()<{ id: string }[]>`
    insert into taste_profiles (workspace_id, track_id, version, track_active, source, palette, composition, typography, mood, subjects, lighting,
      style_brief, negative_brief, centroid_embedding, reference_asset_ids, source_asset_count, dimensions, change_note)
    values (${wsId}, ${trackId}, 1, true, 'auto', ${sql().json(palette as never)}, ${sql().json({ rules: ["Centre the subject"] } as never)},
      ${sql().json({ fonts: [], observed: [] } as never)}, ${sql().json([{ term: "calm", weight: 1 }] as never)}, ${sql().json([{ term: "bottle", weight: 1 }] as never)},
      ${sql().json({ rules: ["Soft window light from one side"] } as never)}, 'Warm, calm still lifes in soft window light.', 'neon, clutter',
      ${emb(true)}::vector, '{}', 6, ${sql().json(DIMS as never)}, 'Learned from 6 images')
    returning id`;
  return p!.id;
}

/** One finished generation of four drafts: draft 0 is warm, the rest cool. Brand match favours a cool one. */
async function addGeneration(wsId: string, userId: string, profileId: string) {
  const [g] = await sql()<{ id: string }[]>`
    insert into generations (workspace_id, user_id, kind, taste_profile_id, status) values (${wsId}, ${userId}, 'generate', ${profileId}, 'done') returning id`;
  const outs: string[] = [];
  for (let k = 0; k < 4; k++) outs.push(await addAsset(wsId, userId, { warm: k === 0, origin: "generated", generationId: g!.id, brand: k === 0 ? 0.4 : 0.6 + k * 0.05 }));
  await sql()`update generations set output_asset_ids = ${outs} where id = ${g!.id}`;
  return { id: g!.id, outs };
}

/** What the rating button does: predict (if not yet), write the rating through RLS, resolve. */
async function pick(wsId: string, userId: string, gen: { id: string; outs: string[] }, index: number) {
  const before = await predictDraftPick({ workspaceId: wsId, generationId: gen.id, userId });
  await asUser(userId, (tx) => tx`insert into taste_feedback (workspace_id, generation_id, asset_id, user_id, rating) values (${wsId}, ${gen.id}, ${gen.outs[index]!}, ${userId}, 'approved')`);
  const resolved = await resolvePrediction({ workspaceId: wsId, context: DRAFT_PICK, subjectId: gen.id, chosenId: gen.outs[index]!, userId });
  return { before, resolved };
}

let alice: Awaited<ReturnType<typeof makeUser>>;
let bob: Awaited<ReturnType<typeof makeUser>>;
let vic: Awaited<ReturnType<typeof makeUser>>;
let ws: string;
let brandId: string;
let profileId: string;

beforeAll(async () => {
  alice = await makeUser("alice");
  bob = await makeUser("bob");
  vic = await makeUser("vic");
  ws = alice.wsId;
  await sql()`insert into workspace_members (workspace_id, user_id, role) values (${ws}, ${bob.id}, 'editor'), (${ws}, ${vic.id}, 'viewer')`;
  brandId = (await defaultTrack(ws)).id;
  profileId = await seedProfile(ws, brandId);
});

afterAll(async () => {
  await sql()`delete from workspaces where id = any(${workspaces}::uuid[])`;
  await sql()`delete from auth.users where id = any(${users}::uuid[])`;
});

const brand = async () => (await getTrack(brandId))!;

describe("predicting the pick (A22, addendum 1 and 3)", () => {
  it("stores one prediction per set of drafts before the pick, with everything needed to audit it", async () => {
    const g = await addGeneration(ws, alice.id, profileId);
    // What generation.ts records today: brand match alone.
    await recordPrediction({ workspaceId: ws, trackId: brandId, userId: alice.id, context: "draft_rank", subjectId: g.id, candidates: g.outs, predictedId: g.outs[3]! });
    const p = (await predictDraftPick({ workspaceId: ws, generationId: g.id, userId: alice.id }))!;
    // No pick history yet: brand match decides, and confidence is plain chance.
    expect(p).toMatchObject({ model_version: "brand-match-0", decided_by: "brand_match", predicted_id: g.outs[3], baseline_id: g.outs[3], chosen_id: null, correct: null });
    expect(p.confidence).toBeCloseTo(0.25, 2);
    const [row] = await sql()<{ holdout: boolean; profile_id: string; profile_version: number; candidates: string[]; user_id: string }[]>`
      select holdout, profile_id, profile_version, candidates, user_id from taste_predictions where workspace_id = ${ws} and context = 'draft_pick' and subject_id = ${g.id}`;
    expect(row).toMatchObject({ holdout: true, profile_id: profileId, profile_version: 1, candidates: g.outs, user_id: alice.id });
    // Asking again returns the stored prediction; it is never remade.
    const again = (await predictDraftPick({ workspaceId: ws, generationId: g.id, userId: bob.id }))!;
    expect(new Date(again.created_at).getTime()).toBe(new Date(p.created_at).getTime());
    const { resolved } = await pick(ws, alice.id, g, 0);
    expect(resolved).toEqual({ correct: false });
    await resolvePrediction({ workspaceId: ws, context: "draft_rank", subjectId: g.id, chosenId: g.outs[0]!, userId: alice.id });
    const stored = (await storedDraftPrediction(ws, g.id))!;
    expect(stored).toMatchObject({ chosen_id: g.outs[0], correct: false });
    // The set is counted once (for draft_pick), with brand match as the baseline.
    const acc = await predictionAccuracy(ws, brandId);
    expect(acc).toMatchObject({ resolved: 1, correct: 0, pending: 0 });
    expect(acc.baseline).toEqual({ resolved: 1, correct: 0 });
    expect(acc.models).toEqual([{ model_version: "brand-match-0", resolved: 1, correct: 0 }]);
  });

  it("cannot predict a pick that already happened, or another workspace's drafts", async () => {
    const g = await addGeneration(ws, alice.id, profileId);
    await asUser(alice.id, (tx) => tx`insert into taste_feedback (workspace_id, generation_id, asset_id, user_id, rating) values (${ws}, ${g.id}, ${g.outs[0]!}, ${alice.id}, 'favorite')`);
    expect(await predictDraftPick({ workspaceId: ws, generationId: g.id, userId: alice.id })).toBeNull();
    const other = await addGeneration(ws, alice.id, profileId);
    expect(await predictDraftPick({ workspaceId: bob.wsId, generationId: other.id, userId: bob.id })).toBeNull();
    await pick(ws, alice.id, other, 0);
  });

  it("fits a model once there are enough picks, records its version, and learns the person's taste", async () => {
    let last: Awaited<ReturnType<typeof pick>> | null = null;
    for (let i = 0; i < 6; i++) last = await pick(ws, alice.id, await addGeneration(ws, alice.id, profileId), 0);
    expect(last!.before!.model_version).toMatch(/^pairwise-logit-1 v\d+$/);
    expect(last!.before!.decided_by).toBe("model");
    expect(last!.before!.confidence).toBeGreaterThan(0.25);
    expect(last!.before!.reason).toMatch(/Past picks lean toward/);
    expect(last!.resolved).toEqual({ correct: true }); // the warm draft, although brand match pointed at a cool one
    const models = await sql()<{ version: number; train_pairs: number; holdout_pairs: number; user_id: string | null }[]>`
      select version, train_pairs, holdout_pairs, user_id from taste_models where track_id = ${brandId} order by version`;
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => m.user_id === alice.id)).toBe(true);
    const acc = await predictionAccuracy(ws, brandId);
    expect(acc.resolved).toBe(8);
    expect(acc.correct).toBeGreaterThanOrEqual(2);
    expect(acc.baseline!.correct).toBe(0);
    expect(acc.models!.some((m) => m.model_version.startsWith("pairwise-logit-1"))).toBe(true);
    // Refitting only happens when the evidence changes.
    const before = models.length;
    await modelFor(await brand(), alice.id);
    await modelFor(await brand(), alice.id);
    const [after] = await sql()<{ n: number }[]>`select count(*)::int as n from taste_models where track_id = ${brandId} and user_id = ${alice.id}`;
    expect(after!.n).toBeLessThanOrEqual(before + 1);
  });

  it("gives two people with different picks different rankings of the same set", async () => {
    // Bob keeps choosing a cool draft on the same brand profile.
    for (let i = 0; i < 7; i++) await pick(ws, bob.id, await addGeneration(ws, bob.id, profileId), 1 + (i % 3));
    const a = await modelFor(await brand(), alice.id, { fallback: false });
    const b = await modelFor(await brand(), bob.id, { fallback: false });
    expect(a.scope).toBe("person");
    expect(a.model && b.model).toBeTruthy();
    const set = await addGeneration(ws, alice.id, profileId);
    const images = await loadImages(ws, set.outs);
    const candidates = set.outs.map((id) => images.get(id)!);
    const pa = predictChoice(a.model!, candidates)!;
    const pb = predictChoice(b.model!, candidates)!;
    expect(pa.predictedId).toBe(set.outs[0]);
    expect(pb.predictedId).not.toBe(set.outs[0]);
    expect(pa.ranked.map((r) => r.id)).not.toEqual(pb.ranked.map((r) => r.id));
    // The page data: each person's own model, and the shared record.
    const mine = await modelOverview(alice.id, ws, await brand(), "me");
    const theirs = await modelOverview(bob.id, ws, await brand(), "me");
    expect(mine.model!.learned).not.toEqual(theirs.model!.learned);
    expect(mine.predictions.length).toBeGreaterThan(0);
    expect(mine.predictions[0]!.drafts.length).toBe(4);
    // A model fitted on one person's choices is theirs alone (RLS).
    const seen = await asUser(vic.id, (tx) => tx<{ user_id: string | null }[]>`select user_id from taste_models where track_id = ${brandId}`);
    expect(seen.every((m) => m.user_id === null)).toBe(true);
    await pick(ws, alice.id, set, 0);
  });
});

describe("single interactions and weights (addendum 2 and 5)", () => {
  it("keeps an excluded interaction out of scores, evidence and the model", async () => {
    const a = await addAsset(ws, alice.id);
    await asUser(alice.id, (tx) => tx`insert into taste_feedback (workspace_id, asset_id, user_id, rating) values (${ws}, ${a}, ${alice.id}, 'rejected')`);
    expect((await signalScores(brandId)).get(a)?.score).toBe(-4);
    const keyBefore = (await loadEvidence(await brand())).key;
    const list = await listSignals(alice.id, ws, await brand(), 5);
    const sig = list.signals.find((s) => s.asset_id === a && s.kind === "reject")!;
    expect(sig).toMatchObject({ excluded: false, weight: -4, mine: true });
    // A viewer may look but not change what the profile learns from.
    await expect(setSignalExcluded(vic.id, ws, sig.id, true)).rejects.toMatchObject({ status: 404 });
    await setSignalExcluded(bob.id, ws, sig.id, true);
    expect((await signalScores(brandId)).get(a)?.score).toBe(3); // only the upload is left
    expect((await loadEvidence(await brand())).key).not.toBe(keyBefore);
    expect((await listSignals(alice.id, ws, await brand(), 5)).excluded).toBe(1);
    await setSignalExcluded(bob.id, ws, sig.id, false);
    expect((await signalScores(brandId)).get(a)?.score).toBe(-4);
  });

  it("applies a profile's own weights within bounds, and a skip can never reject an image", async () => {
    const a = await addAsset(ws, alice.id);
    const s = await updateTrackSettings(await brand(), { weights: { upload: 1, skip: -50, reject: 5 }, experimentation: 0.6 });
    expect(s.weights).toEqual({ upload: 1, skip: -0.5, reject: -0.5 });
    expect(s.experimentation).toBe(0.6);
    expect((await signalScores(brandId)).get(a)?.score).toBe(1);
    for (let i = 0; i < 30; i++) await recommendationFeedback({ userId: alice.id, workspaceId: ws, track: await brand(), action: "seen", assetIds: [a] });
    await sql()`insert into taste_signals (workspace_id, track_id, asset_id, user_id, kind, source) select ${ws}, ${brandId}, ${a}, ${alice.id}, 'skip', 'test' from generate_series(1, 40)`;
    const score = (await signalScores(brandId)).get(a)!;
    expect(score.score).toBe(0);
    expect(score.rejected).toBe(false);
    const back = await updateTrackSettings(await brand(), { weights: {}, experimentation: 0.2 });
    expect(back.weights).toEqual({});
  });
});

describe("recommendations (addendum 6)", () => {
  it("ranks the library for the profile with reasons, differently for two people, and respects feedback", async () => {
    for (let i = 0; i < 3; i++) await addAsset(ws, alice.id, { warm: i % 2 === 0 });
    const forAlice = await recommend({ userId: alice.id, workspaceId: ws, track: await brand(), limit: 6 });
    const forBob = await recommend({ userId: bob.id, workspaceId: ws, track: await brand(), limit: 6 });
    expect(forAlice.items.length).toBeGreaterThan(2);
    expect(forAlice.model).toMatch(/^pairwise-logit-1/);
    expect(forAlice.items[0]!.why.length).toBeGreaterThan(5);
    expect(forAlice.items[0]!.components.taste).toBeGreaterThan(0.5);
    expect(forAlice.items.map((i) => i.id)).not.toEqual(forBob.items.map((i) => i.id));
    // "Not for me" is an explicit dislike: the image leaves the list.
    const gone = forAlice.items[0]!.id;
    expect(await recommendationFeedback({ userId: alice.id, workspaceId: ws, track: await brand(), action: "dislike", assetIds: [gone] })).toBe(1);
    expect((await recommend({ userId: alice.id, workspaceId: ws, track: await brand(), limit: 24 })).items.map((i) => i.id)).not.toContain(gone);
    // Being shown is recorded as a passive view, and lowers the image next time.
    const shown = forAlice.items[1]!.id;
    await recommendationFeedback({ userId: alice.id, workspaceId: ws, track: await brand(), action: "seen", assetIds: [shown] });
    const next = await recommend({ userId: alice.id, workspaceId: ws, track: await brand(), limit: 24 });
    expect(next.items.find((i) => i.id === shown)!.components.exposure).toBeGreaterThan(0.9);
    await expect(recommend({ userId: alice.id, workspaceId: ws, track: await brand(), boardId: "00000000-0000-4000-8000-000000000000" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("drift (A16)", () => {
  it("shows a notice when recent likes move away from the profile, and remembers the answer", async () => {
    const eve = await makeUser("drift");
    const track = await defaultTrack(eve.wsId);
    await seedProfile(eve.wsId, track.id);
    expect((await trackDrift(eve.wsId, track)).show).toBe(false);
    for (let i = 0; i < 10; i++) await addAsset(eve.wsId, eve.id, { warm: false, subjects: ["skyline"] });
    const d = await trackDrift(eve.wsId, track);
    expect(d.report).toMatchObject({ enough: true, moving: true, likes: 8 }); // the newer half of a short history, never fewer than eight
    expect(d.report.headline).toMatch(/cooler colours/);
    expect(d.show).toBe(true);
    await decideDrift(eve.wsId, track, "snooze");
    expect((await trackDrift(eve.wsId, (await getTrack(track.id))!)).show).toBe(false);
    await decideDrift(eve.wsId, (await getTrack(track.id))!, "keep");
    const kept = await trackDrift(eve.wsId, (await getTrack(track.id))!);
    expect(kept.show).toBe(false);
    expect(kept.decision).toMatchObject({ decision: "keep", signature: d.report.signature });
    // A different drift shows again.
    for (let i = 0; i < 4; i++) await addAsset(eve.wsId, eve.id, { warm: false, subjects: ["forest"] });
    for (let i = 0; i < 4; i++) await addAsset(eve.wsId, eve.id, { warm: false, subjects: ["forest", "skyline"] });
    expect((await trackDrift(eve.wsId, (await getTrack(track.id))!)).show).toBe(true);
    // Update: a new version, marked as a drift update, and the notice is gone.
    const r = await decideDrift(eve.wsId, (await getTrack(track.id))!, "update");
    const [v] = await sql()<{ change_reason: string; version: number; parent_id: string | null }[]>`select change_reason, version, parent_id from taste_profiles where id = ${r.version_id!}`;
    expect(v).toMatchObject({ change_reason: "drift_update", version: 2 });
    expect(v!.parent_id).toBeTruthy();
    // Whatever drift is left right after the update counts as answered.
    expect((await trackDrift(eve.wsId, (await getTrack(track.id))!)).show).toBe(false);
    expect((await getTrack(track.id))!.settings).toMatchObject({ drift: { decision: "keep" } });
    // The recent likes counted three times as much, so the palette really moved toward them.
    const moved = (await activeTaste(eve.wsId, null, track.id))!;
    expect(moved.palette.some((p) => ["#1f4e79", "#5b8db8", "#cfe0ee"].includes(p.hex.toLowerCase()))).toBe(true);
  });
});

describe("conflicts (A21)", () => {
  it("lists contradictions with evidence and settles each with one action", async () => {
    const carl = await makeUser("conflict");
    const track = await defaultTrack(carl.wsId);
    const pid = await seedProfile(carl.wsId, track.id);
    await editTasteRule(carl.wsId, carl.id, track.id, { op: "add", dimension: "lighting", text: "Hard direct flash for drama" });
    await editTasteRule(carl.wsId, carl.id, track.id, { op: "add", dimension: "texture", text: "Never use glossy chrome" });
    void pid;
    for (let i = 0; i < 3; i++) {
      const a = await addAsset(carl.wsId, carl.id, { warm: false });
      await asUser(carl.id, (tx) => tx`insert into taste_feedback (workspace_id, asset_id, user_id, rating) values (${carl.wsId}, ${a}, ${carl.id}, 'approved')`);
    }
    const t = async () => (await getTrack(track.id))!;
    const first = await trackConflicts(carl.wsId, await t());
    expect(first.approvals).toBe(3);
    const rr = first.conflicts.find((c) => c.kind === "rule_vs_rule")!;
    const an = first.conflicts.find((c) => c.kind === "approval_vs_never")!;
    expect(rr.evidence.map((e) => e.text)).toEqual(["Soft window light from one side", "Hard direct flash for drama"]);
    expect(an.evidence).toHaveLength(3);
    // Only a resolution the server offered can run.
    await expect(resolveConflict({ workspaceId: carl.wsId, track: await t(), userId: carl.id, conflictId: "rr-bogus", resolution: "keep_first" })).rejects.toMatchObject({ status: 400 });
    await resolveConflict({ workspaceId: carl.wsId, track: await t(), userId: carl.id, conflictId: rr.id, resolution: "keep_first" });
    const active = (await activeTaste(carl.wsId, null, track.id))!;
    expect(dimensionsOf(active).lighting.rules).toEqual(["Soft window light from one side"]);
    expect(active.change_reason).toBe("conflict_resolution");
    // Keep the rule, stop learning from those approvals.
    await resolveConflict({ workspaceId: carl.wsId, track: await t(), userId: carl.id, conflictId: an.id, resolution: "exclude" });
    const [ex] = await sql()<{ n: number }[]>`select count(*)::int as n from taste_signals where track_id = ${track.id} and excluded`;
    expect(ex!.n).toBe(3);
    expect((await trackConflicts(carl.wsId, await t())).conflicts).toEqual([]);
    // Dismissing sticks.
    await editTasteRule(carl.wsId, carl.id, track.id, { op: "add", dimension: "emotion", text: "Should feel energetic and loud" });
    const again = await trackConflicts(carl.wsId, await t());
    expect(again.conflicts).toHaveLength(1);
    await resolveConflict({ workspaceId: carl.wsId, track: await t(), userId: carl.id, conflictId: again.conflicts[0]!.id, resolution: "dismiss" });
    expect(await trackConflicts(carl.wsId, await t())).toMatchObject({ conflicts: [], dismissed: 1 });
  });
});

describe("timeline and versions (A17, addendum 4)", () => {
  it("tells the story of a profile with parents, reasons and what changed, and compares two versions", async () => {
    const r1 = await editTasteRule(ws, alice.id, brandId, { op: "add", dimension: "lighting", text: "Keep shadows open" });
    const { entries, held_out_pairs } = await trackTimeline(alice.id, ws, await brand());
    expect(entries[0]).toMatchObject({ id: r1.id, is_active: true, reason: "edit", reason_label: "Edited by hand", parent_version: entries[1]!.version });
    expect(entries[0]!.summary).toContain("lighting (1 added)");
    const firstVersion = entries[entries.length - 1]!;
    expect(firstVersion).toMatchObject({ version: 1, reason: "rebuild", parent_version: null });
    expect(firstVersion.summary).toMatch(/^The first version: 3 colours and 5 rules/);
    // Versions are evaluated on the held-out comparisons, and the result is stored.
    expect(held_out_pairs).toBeGreaterThan(0);
    expect(firstVersion.evaluation).toMatchObject({ pairs: held_out_pairs });
    const [stored] = await sql()<{ evaluation: { pairs: number } }[]>`select evaluation from taste_profiles where id = ${firstVersion.id}`;
    expect(stored!.evaluation.pairs).toBe(held_out_pairs);
    const cmp = await compareVersions(alice.id, ws, entries[0]!.id, firstVersion.id);
    expect(cmp.older.version).toBe(1);
    expect(cmp.diff.rules.lighting.added).toEqual(["Keep shadows open"]);
    expect(cmp.newer.rules.lighting).toContain("Keep shadows open");
    // Versions of different tracks, or another workspace's, cannot be compared.
    await expect(compareVersions(bob.id, bob.wsId, entries[0]!.id, firstVersion.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe("comparing and blending tracks (A18, A19)", () => {
  it("compares two visible tracks, hides personal ones from others, and blends into a normal track", async () => {
    const client = await createTrack({ workspaceId: ws, userId: alice.id, kind: "client", name: "Client" });
    const personal = await createTrack({ workspaceId: ws, userId: alice.id, kind: "personal", name: "Mine" });
    const empty = await compareTracks(alice.id, ws, brandId, client.id);
    expect(empty).toMatchObject({ enough: false, percent: null, b: { name: "Client", version: null } });
    const cool = COOL.map((hex, i) => ({ hex, role: i === 0 ? "primary" : "secondary", weight: 0.33 }));
    const clientDims = { ...DIMS, lighting: { summary: "", rules: ["Hard direct flash on every product"] }, texture: { summary: "", rules: ["Glossy chrome surfaces"] } };
    for (const t of [client, personal]) {
      await sql()`
        insert into taste_profiles (workspace_id, track_id, version, track_active, source, palette, composition, typography, mood, subjects, lighting, style_brief, negative_brief, reference_asset_ids, source_asset_count, dimensions)
        values (${ws}, ${t.id}, 1, true, 'auto', ${sql().json(cool as never)}, '{}', '{}', ${sql().json([{ term: "energetic", weight: 1 }] as never)}, '[]', '{}', 'Cool and hard.', 'beige', '{}', 3, ${sql().json(clientDims as never)})`;
    }
    const c = await compareTracks(alice.id, ws, brandId, client.id);
    expect(c.enough).toBe(true);
    expect(c.percent).toBeLessThan(75);
    expect(c.dimensions.lighting.disagreements.length).toBe(1);
    expect(c.a).toMatchObject({ name: "Brand", kind: "brand" });
    // Bob cannot compare against Alice's personal profile; Alice can.
    await expect(compareTracks(bob.id, ws, brandId, personal.id)).rejects.toMatchObject({ status: 404 });
    expect((await compareTracks(alice.id, ws, brandId, personal.id)).enough).toBe(true);
    await expect(compareTracks(alice.id, ws, brandId, brandId)).rejects.toMatchObject({ status: 400 });

    await expect(blendTracks({ workspaceId: ws, userId: bob.id, name: "Sneaky", kind: "professional", sources: [{ trackId: brandId, weight: 50 }, { trackId: personal.id, weight: 50 }] })).rejects.toMatchObject({ status: 404 });
    const r = await blendTracks({ workspaceId: ws, userId: alice.id, name: "Brand x Client", kind: "professional", sources: [{ trackId: brandId, weight: 70 }, { trackId: client.id, weight: 30 }] });
    const blended = (await getTrack(r.track.id))!;
    const v = (await activeTaste(ws, null, blended.id))!;
    expect(v).toMatchObject({ source: "blend", version: 1, change_reason: "blend" });
    expect(dimensionsOf(v).lighting.rules).toContain("Soft window light from one side");
    expect(dimensionsOf(v).lighting.rules).not.toContain("Hard direct flash on every product");
    expect(r.blend.conflicts.some((x) => x.dropped.from === "Client")).toBe(true);
    expect(r.blend.rules.find((x) => x.text === "Centre the subject")!.from).toEqual(["Brand", "Client"]);
    expect(blended.blend).toMatchObject({ sources: [{ name: "Brand", weight: 0.7 }, { name: "Client", weight: 0.3 }] });
    // The blend is a normal, editable track.
    await editTasteRule(ws, alice.id, blended.id, { op: "add", dimension: "emotion", text: "Leave room to breathe" });
    expect((await activeTaste(ws, null, blended.id))!.version).toBe(2);
  });
});

describe("attributes and corrections (addendum 7)", () => {
  it("stores what was read with confidence and model version, and a correction wins from then on", async () => {
    const a = await addAsset(ws, alice.id);
    const rows = await attributesFor(vic.id, ws, a);
    expect(rows.find((r) => r.key === "lighting")).toMatchObject({ value: "soft window light", confidence: 0.4, model_version: "local", source: "model" });
    expect(rows.find((r) => r.key === "warmth")).toMatchObject({ value: "warm", confidence: 0.9, model_version: "palette-lab-1" });
    // A viewer cannot correct; an editor can.
    await expect(correctAttribute({ userId: vic.id, workspaceId: ws, assetId: a, key: "lighting", value: "hard direct flash" })).rejects.toThrow();
    await expect(correctAttribute({ userId: bob.id, workspaceId: ws, assetId: a, key: "warmth", value: "purple" })).rejects.toMatchObject({ status: 400 });
    const fixed = await correctAttribute({ userId: bob.id, workspaceId: ws, assetId: a, key: "lighting", value: "hard direct flash" });
    expect(fixed.find((r) => r.key === "lighting")).toMatchObject({ value: "hard direct flash", confidence: 1, source: "correction", original_value: "soft window light", model_version: "local" });
    // Reading again does not put the model's value back, and the image carries the correction wherever it is used.
    expect((await attributesFor(alice.id, ws, a)).find((r) => r.key === "lighting")!.value).toBe("hard direct flash");
    expect((await loadImages(ws, [a])).get(a)!.analysis!.lighting).toBe("hard direct flash");
    // Not reachable from another workspace.
    await expect(attributesFor(bob.id, bob.wsId, a)).rejects.toMatchObject({ status: 404 });
  });
});

describe("explanations and translations (A15, A23)", () => {
  it("explains a fit locally with named rules and colours, and refuses invisible profiles", async () => {
    const a = await addAsset(ws, alice.id);
    const fit = await explainFit(a, { workspaceId: ws, trackId: brandId, userId: alice.id });
    expect(fit.source).toBe("local");
    expect(fit.reasons.length).toBeGreaterThanOrEqual(2);
    expect(fit.reasons.some((r) => r.kind === "colour" && r.hex === "#c9632b")).toBe(true);
    expect(fit.reasons.some((r) => r.kind === "rule" && r.rule === "Soft window light from one side")).toBe(true);
    expect(fit.caution).toBeTruthy();
    // Claude is not configured here: asking for it still answers, labelled local.
    expect((await explainFit(a, { workspaceId: ws, trackId: brandId, userId: alice.id }, { claude: true })).source).toBe("local");
    const [mine] = await sql()<{ id: string }[]>`select id from taste_tracks where workspace_id = ${ws} and kind = 'personal'`;
    await expect(explainFit(a, { workspaceId: ws, trackId: mine!.id, userId: bob.id })).rejects.toMatchObject({ status: 404 });
    await expect(explainFit(a, { workspaceId: bob.wsId, userId: bob.id })).rejects.toMatchObject({ status: 404 });
  });

  it("translates a profile, stores it on the track, and generation prompts pick it up", async () => {
    const tr = await translateTrack(ws, await brand());
    expect(tr).toMatchObject({ source: "local", model: null });
    expect(tr.fashion.rules.length).toBeGreaterThan(1);
    expect(tr.photography.rules[0]).toMatch(/^Light: soft window light/);
    const taste = (await activeTaste(ws, null, brandId))!;
    expect(tr.profile_version).toBe(taste.version);
    const kit = { brand_name: null, do_list: [], dont_list: [] };
    expect(assemblePrompt({ userPrompt: "a wool coat, lookbook", mode: "generate", taste, kit }).finalPrompt).toContain("For fashion:");
    expect(assemblePrompt({ userPrompt: "a bottle on a shelf", mode: "generate", taste, kit }).finalPrompt).not.toContain("For fashion:");
  });
});
