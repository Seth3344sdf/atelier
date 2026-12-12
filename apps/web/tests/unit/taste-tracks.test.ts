/**
 * Taste core against the test database: tracks, the signal ledger and its triggers, rebuilds with
 * locks and board exclusion, rule edits, prediction accuracy, reset and delete.
 * Runs with the local LLM (no key in the test environment), so it costs nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asUser, serviceDb } from "@/lib/db";
import { createTrack, defaultTrack, deleteTrack, getTrack, listTracks, renameTrack, resetTrack, setLearningPaused, setTrackLocks } from "@/lib/taste/tracks";
import { recordSignal, signalScores, listRegions, removeRegion } from "@/lib/taste/signals";
import { predictionAccuracy, recordPrediction, resolvePrediction } from "@/lib/taste/accuracy";
import { editTaste, editTasteRule, loadTasteSources, rebuildTaste, restoreTaste } from "@/lib/taste/rebuild";
import { activeTaste, tasteById } from "@/lib/taste/repo";
import { tasteOverview } from "@/lib/taste/api";
import { setLock } from "@/lib/taste/locks";
import { planGeneration } from "@/lib/generation";
import { cropRegion } from "@/lib/taste/learn-dimensions";
import { generateRequestSchema } from "@atelier/shared";
import sharp from "sharp";

process.env.LLM_PROVIDER = "local";

const sql = () => serviceDb();
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
const users: string[] = [];
const workspaces: string[] = [];

async function makeUser(tag: string) {
  const [u] = await sql()<{ id: string }[]>`insert into auth.users (email) values (${`taste-${tag}-${stamp}@test.local`}) returning id`;
  const [w] = await sql()<{ id: string }[]>`select id from workspaces where owner_id = ${u!.id}`;
  users.push(u!.id);
  workspaces.push(w!.id);
  return { id: u!.id, wsId: w!.id };
}

let n = 0;
async function addAsset(wsId: string, userId: string, o: { hex?: string; origin?: string; owned?: boolean; lighting?: string; type?: string | null; generationId?: string } = {}) {
  const analysis = {
    caption: "a test image", composition: "centred subject", lighting: o.lighting ?? "soft window light", mood: ["calm", "warm"],
    subjects: ["bottle"], typography_observed: o.type ?? null, style_keywords: ["minimal", "film grain"], camera: "50mm", background: "linen",
    quality_notes: "", tags: ["bottle"], subject_bbox: null,
  };
  const origin = o.origin ?? "upload";
  const [a] = await sql()<{ id: string }[]>`
    insert into assets (workspace_id, created_by, origin, storage_path, license, is_brand_owned, analysis, palette, generation_id)
    values (${wsId}, ${userId}, ${origin}, ${`t/${stamp}/${n++}.png`}, ${origin === "generated" ? "generated" : o.owned ? "owned" : "third_party_saved"},
      ${Boolean(o.owned)}, ${sql().json(analysis as never)}, ${sql().json([{ hex: o.hex ?? "#1f6f54", proportion: 1 }] as never)}, ${o.generationId ?? null})
    returning id`;
  return a!.id;
}

async function signalsFor(assetId: string) {
  return sql()<{ kind: string; track_id: string; source: string; user_id: string | null }[]>`
    select kind, track_id, source, user_id from taste_signals where asset_id = ${assetId} order by created_at, kind`;
}

let alice: Awaited<ReturnType<typeof makeUser>>;
let bob: Awaited<ReturnType<typeof makeUser>>;
let ws: string;

beforeAll(async () => {
  alice = await makeUser("alice");
  bob = await makeUser("bob");
  ws = alice.wsId;
  // Bob is an editor in Alice's workspace too.
  await sql()`insert into workspace_members (workspace_id, user_id, role) values (${ws}, ${bob.id}, 'editor')`;
});

afterAll(async () => {
  await sql()`delete from workspaces where id = any(${workspaces}::uuid[])`;
  await sql()`delete from auth.users where id = any(${users}::uuid[])`;
});

describe("tracks (A10)", () => {
  it("gives every workspace one default brand track, created on first use", async () => {
    const a = await defaultTrack(ws);
    const b = await defaultTrack(ws);
    expect(a.id).toBe(b.id);
    expect(a).toMatchObject({ kind: "brand", is_default: true, name: "Brand", learning_paused: false, locks: { dimensions: [], rules: [], colors: [] } });
    const [c] = await sql()<{ n: number }[]>`select count(*)::int as n from taste_tracks where workspace_id = ${ws}`;
    expect(c!.n).toBe(1);
  });

  it("a personal track is visible only to its owner; shared kinds to every member", async () => {
    const mine = await createTrack({ workspaceId: ws, userId: alice.id, kind: "personal", name: "Alice at home" });
    const client = await createTrack({ workspaceId: ws, userId: alice.id, kind: "client", name: "Maison Verte" });
    expect(mine.owner_user_id).toBe(alice.id);
    expect(client.owner_user_id).toBeNull();
    expect((await listTracks(alice.id, ws)).map((t) => t.name)).toEqual(["Brand", "Alice at home", "Maison Verte"]);
    expect((await listTracks(bob.id, ws)).map((t) => t.name)).toEqual(["Brand", "Maison Verte"]);
    expect(await getTrack(mine.id, bob.id)).toBeNull();
    expect((await getTrack(mine.id, alice.id))?.id).toBe(mine.id);
    // Bob cannot rename, lock, pause, reset or delete it either.
    await expect(renameTrack({ workspaceId: ws, trackId: mine.id, userId: bob.id, name: "Bob's now" })).rejects.toThrow(/not found/i);
    await expect(setTrackLocks({ workspaceId: ws, trackId: mine.id, userId: bob.id, locks: { dimensions: ["color"], rules: [], colors: [] } })).rejects.toThrow(/not found/i);
    await expect(resetTrack({ workspaceId: ws, trackId: mine.id, userId: bob.id })).rejects.toThrow(/not found/i);
    await expect(deleteTrack({ workspaceId: ws, trackId: mine.id, userId: bob.id })).rejects.toThrow(/not found/i);
    // A track id from another workspace is not accepted.
    await expect(renameTrack({ workspaceId: bob.wsId, trackId: client.id, userId: bob.id, name: "x" })).rejects.toThrow(/not found/i);
  });

  it("renames, refuses duplicate names, and starts a new track as a copy when asked", async () => {
    const t = await createTrack({ workspaceId: ws, userId: alice.id, kind: "professional" });
    expect(t.name).toBe("Professional");
    await expect(createTrack({ workspaceId: ws, userId: alice.id, kind: "professional", name: "professional" })).rejects.toThrow(/already a profile/);
    expect((await renameTrack({ workspaceId: ws, trackId: t.id, userId: alice.id, name: "  Studio   work " })).name).toBe("Studio work");
    await expect(renameTrack({ workspaceId: ws, trackId: t.id, userId: alice.id, name: "Brand" })).rejects.toThrow(/already a profile/);
  });
});

describe("versions belong to a track (A11, F1)", () => {
  let wsId: string;
  let owner: string;
  beforeAll(async () => {
    const u = await makeUser("versions");
    wsId = u.wsId;
    owner = u.id;
  });

  it("a row inserted the old way lands on the default track and old readers still work", async () => {
    await sql()`insert into taste_profiles (workspace_id, version, is_active, style_brief) values (${wsId}, 1, true, 'warm, earthy')`;
    const def = await defaultTrack(wsId);
    const cur = await activeTaste(wsId);
    expect(cur).toMatchObject({ track_id: def.id, version: 1, is_active: true, track_active: true, style_brief: "warm, earthy" });
    // The old way of replacing the active version: clear is_active, insert the next one.
    await sql()`update taste_profiles set is_active = false where workspace_id = ${wsId} and is_active`;
    await sql()`insert into taste_profiles (workspace_id, version, is_active, style_brief) values (${wsId}, 2, true, 'cool, sharp')`;
    expect((await activeTaste(wsId))?.style_brief).toBe("cool, sharp");
    const rows = await sql()<{ version: number; is_active: boolean; track_active: boolean }[]>`select version, is_active, track_active from taste_profiles where workspace_id = ${wsId} order by version`;
    expect(rows).toEqual([{ version: 1, is_active: false, track_active: false }, { version: 2, is_active: true, track_active: true }]);
  });

  it("each track has its own versions and its own active one; is_active stays the default track's", async () => {
    const other = await createTrack({ workspaceId: wsId, userId: owner, kind: "client", name: "Client A", seedFromTrackId: (await defaultTrack(wsId)).id });
    const seeded = await activeTaste(wsId, null, other.id);
    expect(seeded).toMatchObject({ version: 1, source: "seed", track_active: true, is_active: false, style_brief: "cool, sharp", change_note: "Started as a copy of Brand" });
    // Editing the client track does not move the brand track.
    const brief = "A long enough brief for the client track. ".repeat(3);
    const id = await editTaste(wsId, owner, { style_brief: brief, negative_brief: "neon" }, other.id);
    const edited = await tasteById(id);
    expect(edited).toMatchObject({ version: 2, source: "edit", track_id: other.id, track_active: true, is_active: false });
    expect((await activeTaste(wsId))?.style_brief).toBe("cool, sharp");
    expect((await activeTaste(wsId, null, other.id))?.style_brief).toBe(brief);
    const active = await sql()<{ n: number }[]>`select count(*)::int as n from taste_profiles where workspace_id = ${wsId} and is_active`;
    expect(active[0]!.n).toBe(1);
    // Restore v1 of the client track: a new version 3 on that track only.
    const restored = await tasteById(await restoreTaste(wsId, owner, seeded!.id));
    expect(restored).toMatchObject({ version: 3, track_id: other.id, style_brief: "cool, sharp", change_note: "Restored version 1" });
    const overview = await tasteOverview(owner, wsId, other.id);
    expect(overview.history.map((h) => [h.version, h.is_active])).toEqual([[3, true], [2, false], [1, false]]);
    expect((await tasteOverview(owner, wsId)).history.map((h) => h.version)).toEqual([2, 1]);
  });

  it("refuses a version from a track in another workspace", async () => {
    const foreign = await defaultTrack(ws);
    await expect(sql()`insert into taste_profiles (workspace_id, track_id, version, track_active) values (${wsId}, ${foreign.id}, 9, false)`).rejects.toThrow(/another workspace/);
  });
});

describe("the signal ledger (A3, A5)", () => {
  it("records a save or an upload for every new library image, never for generated ones or logos", async () => {
    const def = await defaultTrack(ws);
    const up = await addAsset(ws, alice.id, { origin: "upload" });
    const saved = await addAsset(ws, alice.id, { origin: "extension" });
    const gen = await addAsset(ws, alice.id, { origin: "generated" });
    expect(await signalsFor(up)).toEqual([{ kind: "upload", track_id: def.id, source: "library", user_id: alice.id }]);
    expect(await signalsFor(saved)).toEqual([{ kind: "save", track_id: def.id, source: "library", user_id: alice.id }]);
    expect(await signalsFor(gen)).toEqual([]);
  });

  it("copies every rating into the ledger, into the track the image was generated with", async () => {
    const def = await defaultTrack(ws);
    const personal = (await listTracks(alice.id, ws)).find((t) => t.kind === "personal")!;
    await sql()`insert into taste_profiles (workspace_id, track_id, version, track_active, style_brief) values (${ws}, ${personal.id}, 1, true, 'mine')`;
    const profile = await activeTaste(ws, null, personal.id);
    const [g] = await sql()<{ id: string }[]>`
      insert into generations (workspace_id, user_id, kind, taste_profile_id, status) values (${ws}, ${alice.id}, 'generate', ${profile!.id}, 'done') returning id`;
    const out = await addAsset(ws, alice.id, { origin: "generated", generationId: g!.id });
    // Through Row Level Security, the way the rating buttons write it.
    await asUser(alice.id, (tx) => tx`insert into taste_feedback (workspace_id, generation_id, asset_id, user_id, rating, reason) values (${ws}, ${g!.id}, ${out}, ${alice.id}, 'approved', null)`);
    await asUser(bob.id, (tx) => tx`insert into taste_feedback (workspace_id, generation_id, asset_id, user_id, rating, reason) values (${ws}, ${g!.id}, ${out}, ${bob.id}, 'rejected', 'too dark')`);
    const rows = await sql()<{ kind: string; track_id: string; user_id: string; note: string | null; has_feedback: boolean }[]>`
      select kind, track_id, user_id, note, feedback_id is not null as has_feedback from taste_signals where asset_id = ${out} order by created_at`;
    expect(rows).toEqual([
      { kind: "approve", track_id: personal.id, user_id: alice.id, note: null, has_feedback: true }, // the owner's rating teaches her personal track
      { kind: "reject", track_id: def.id, user_id: bob.id, note: "too dark", has_feedback: true }, // nobody else's does
    ]);
    // A favourite on a library image goes to the brand track.
    const lib = await addAsset(ws, alice.id);
    await asUser(alice.id, (tx) => tx`insert into taste_feedback (workspace_id, asset_id, user_id, rating) values (${ws}, ${lib}, ${alice.id}, 'favorite')`);
    expect((await signalsFor(lib)).map((s) => [s.kind, s.track_id])).toEqual([["upload", def.id], ["favourite", def.id]]);
    expect((await signalScores(def.id)).get(lib)?.score).toBe(1.8);
  });

  it("recordSignal validates, defaults to the brand track, and respects a paused track", async () => {
    const def = await defaultTrack(ws);
    const a = await addAsset(ws, alice.id);
    const id = await recordSignal({ workspaceId: ws, kind: "export", assetId: a, userId: alice.id, source: "export" });
    expect(id).toBeTruthy();
    expect((await signalsFor(a)).map((s) => s.kind).sort()).toEqual(["export", "upload"]);
    expect((await signalScores(def.id)).get(a)?.score).toBe(0.9);
    await expect(recordSignal({ workspaceId: ws, kind: "region_like", assetId: a, userId: alice.id })).rejects.toThrow(/needs its box/);
    await expect(recordSignal({ workspaceId: ws, kind: "export", assetId: a, region: { x: 0, y: 0, w: 0.5, h: 0.5 } })).rejects.toThrow(/Only region signals/);
    await expect(recordSignal({ workspaceId: bob.wsId, kind: "export", assetId: a })).rejects.toThrow(/not found/i); // another workspace's image
    await expect(recordSignal({ workspaceId: ws, kind: "nonsense" as never })).rejects.toThrow(/Unknown signal/);
    // Signals with no library image (quiz sets) are allowed.
    expect(await recordSignal({ workspaceId: ws, kind: "quiz_pick", userId: alice.id, meta: { image: "q-014" }, source: "quiz" })).toBeTruthy();
    // Someone else's personal track is never taught by another person: the signal goes to the brand track.
    const personal = (await listTracks(alice.id, ws)).find((t) => t.kind === "personal")!;
    const sid = await recordSignal({ workspaceId: ws, kind: "edit_accept", assetId: a, userId: bob.id, trackId: personal.id });
    const [row] = await sql()<{ track_id: string }[]>`select track_id from taste_signals where id = ${sid}`;
    expect(row!.track_id).toBe(def.id);

    const paused = await createTrack({ workspaceId: ws, userId: alice.id, kind: "client", name: "Paused client" });
    await setLearningPaused({ workspaceId: ws, trackId: paused.id, userId: alice.id, paused: true });
    expect(await recordSignal({ workspaceId: ws, kind: "export", assetId: a, userId: alice.id, trackId: paused.id })).toBeNull();
    const [c] = await sql()<{ n: number }[]>`select count(*)::int as n from taste_signals where track_id = ${paused.id}`;
    expect(c!.n).toBe(0);
  });

  it("stores regions with their box and aspects; they can be listed and removed (A6)", async () => {
    const a = await addAsset(ws, alice.id);
    const id = await recordSignal({ workspaceId: ws, kind: "region_like", assetId: a, userId: alice.id, region: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, aspects: ["light", "colour"], note: "this glow", source: "region" });
    await recordSignal({ workspaceId: ws, kind: "region_dislike", assetId: a, userId: bob.id, region: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, aspects: ["type"] });
    const regions = await listRegions(bob.id, ws, a);
    expect(regions.map((r) => [r.kind, r.region, r.aspects, r.note])).toEqual([
      ["region_like", { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, ["light", "colour"], "this glow"],
      ["region_dislike", { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, ["type"], null],
    ]);
    await removeRegion(alice.id, ws, id!);
    expect(await listRegions(alice.id, ws, a)).toHaveLength(1);
    await expect(removeRegion(alice.id, ws, id!)).rejects.toThrow(/already gone/);
    // Someone outside the workspace sees nothing.
    const outsider = await makeUser("outsider");
    expect(await listRegions(outsider.id, ws, a)).toEqual([]);
  });

  it("crops exactly the marked box", async () => {
    const png = await sharp({ create: { width: 200, height: 100, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const meta = await sharp(await cropRegion(png, { x: 0.25, y: 0.5, w: 0.5, h: 0.25 })).metadata();
    expect([meta.width, meta.height]).toEqual([100, 25]);
  });
});

describe("rebuilds: signals, locks and excluded boards (A5, A12, A13)", () => {
  let wsId: string;
  let owner: string;
  const ids: string[] = [];
  beforeAll(async () => {
    const u = await makeUser("rebuild");
    wsId = u.wsId;
    owner = u.id;
    for (const hex of ["#1f6f54", "#237a5c", "#1a6048", "#2a8566"]) ids.push(await addAsset(wsId, owner, { hex, owned: true }));
  });

  it("weighs images by their signals", async () => {
    const liked = await addAsset(wsId, owner, { hex: "#c9a227" });
    const rejected = await addAsset(wsId, owner, { hex: "#ff00ff" });
    const draft = await addAsset(wsId, owner, { origin: "generated" });
    const exported = await addAsset(wsId, owner, { origin: "generated" });
    await asUser(owner, (tx) => tx`insert into taste_feedback (workspace_id, asset_id, user_id, rating) values (${wsId}, ${liked}, ${owner}, 'favorite'), (${wsId}, ${rejected}, ${owner}, 'rejected')`);
    await recordSignal({ workspaceId: wsId, kind: "export", assetId: exported, userId: owner });
    await recordSignal({ workspaceId: wsId, kind: "export", assetId: rejected, userId: owner }); // exporting a rejected image changes nothing
    const { assets } = await loadTasteSources(wsId);
    const by = new Map(assets.map((a) => [a.id, a]));
    expect(by.get(ids[0]!)).toMatchObject({ weightClass: "brand", boost: 1 });
    expect(by.get(liked)).toMatchObject({ weightClass: "inspiration", boost: 1.375 });
    expect(by.get(rejected)).toMatchObject({ weightClass: "rejected" });
    expect(by.has(draft)).toBe(false); // an unrated draft teaches nothing
    expect(by.get(exported)).toMatchObject({ weightClass: "approved", boost: 0.6 });
  });

  it("leaves out images whose only boards are excluded, but keeps the brand's own work", async () => {
    const onExcluded = await addAsset(wsId, owner, { hex: "#00ffff" });
    const onBoth = await addAsset(wsId, owner, { hex: "#00eeee" });
    const [ex] = await sql()<{ id: string }[]>`insert into boards (workspace_id, name, exclude_from_taste) values (${wsId}, 'Client refs', true) returning id`;
    const [inc] = await sql()<{ id: string }[]>`insert into boards (workspace_id, name) values (${wsId}, 'Mood') returning id`;
    await sql()`insert into board_items (board_id, asset_id, shape_id) values (${ex!.id}, ${onExcluded}, 's1'), (${ex!.id}, ${onBoth}, 's2'), (${inc!.id}, ${onBoth}, 's3'), (${ex!.id}, ${ids[0]!}, 's4')`;
    const { assets, excluded } = await loadTasteSources(wsId);
    const have = new Set(assets.map((a) => a.id));
    expect(have.has(onExcluded)).toBe(false);
    expect(have.has(onBoth)).toBe(true);
    expect(have.has(ids[0]!)).toBe(true); // brand-owned, even though its only board is excluded
    expect(excluded).toBe(1);
    // Including the board again brings the image back.
    await sql()`update boards set exclude_from_taste = false where id = ${ex!.id}`;
    expect((await loadTasteSources(wsId)).assets.some((a) => a.id === onExcluded)).toBe(true);
    await sql()`update boards set exclude_from_taste = true where id = ${ex!.id}`;
    expect((await tasteOverview(owner, wsId)).excluded_boards.map((b) => b.name)).toEqual(["Client refs"]);
  });

  it("a rebuild cannot change a locked rule, dimension or colour", async () => {
    const def = await defaultTrack(wsId);
    const v1 = await tasteById((await rebuildTaste(wsId, { force: true, reason: "manual" }))!);
    expect(v1).toMatchObject({ version: 1, source: "auto", track_active: true, is_active: true });
    expect(v1!.dimensions?.source).toBe("local");
    expect(v1!.change_note).toMatch(/^Learned from \d+ images \(manual\)$/);
    // Write a rule by hand in each of two dimensions, then lock: one rule, one whole dimension, one colour.
    await editTasteRule(wsId, owner, null, { op: "add", dimension: "lighting", text: "Always one candle, never daylight" });
    const v3 = await tasteById((await editTasteRule(wsId, owner, null, { op: "add", dimension: "emotion", text: "Quiet enough to hear paper" })).id);
    expect(v3!.version).toBe(3);
    expect(v3!.lighting.rules).toContain("Always one candle, never daylight"); // the column the prompt assembler reads follows the dimension
    const colour = v3!.palette[0]!;
    let locks = setLock(def.locks, { type: "rule", dimension: "lighting", text: "Always one candle, never daylight" }, true);
    locks = setLock(locks, { type: "dimension", dimension: "emotion" }, true);
    locks = setLock(locks, { type: "color", hex: colour.hex }, true);
    await setTrackLocks({ workspaceId: wsId, trackId: def.id, userId: owner, locks });

    // A locked rule cannot be edited or removed until it is unlocked.
    const at = v3!.dimensions!.lighting.rules.indexOf("Always one candle, never daylight");
    await expect(editTasteRule(wsId, owner, null, { op: "remove", dimension: "lighting", index: at })).rejects.toThrow(/locked/);
    await expect(editTasteRule(wsId, owner, null, { op: "edit", dimension: "emotion", index: 0, text: "Something else entirely" })).rejects.toThrow(/locked/);

    // The library changes completely: the old images go, magenta daylight ones arrive.
    await sql()`update assets set status = 'removed' where id = any(${ids}::uuid[])`;
    for (let i = 0; i < 5; i++) await addAsset(wsId, owner, { hex: "#ff00aa", owned: true, lighting: "bright daylight" });
    const v4 = await tasteById((await rebuildTaste(wsId, { force: true }))!);
    expect(v4!.version).toBe(4);
    expect(v4!.dimensions!.lighting.rules).toContain("Always one candle, never daylight");
    expect(v4!.lighting.rules).toContain("Always one candle, never daylight");
    expect(v4!.dimensions!.emotion).toEqual(v3!.dimensions!.emotion);
    expect(v4!.palette.find((p) => p.hex === colour.hex)).toEqual(colour);
    // What was not locked did follow the new images.
    expect(v4!.palette.some((p) => p.hex.startsWith("#ff00a") || p.hex.startsWith("#fe00a") || p.hex.startsWith("#ff01a"))).toBe(true);
    expect(v4!.dimensions!.lighting.summary).toMatch(/bright daylight/);

    // Unlocked, the next rebuild is free to drop them.
    await setTrackLocks({ workspaceId: wsId, trackId: def.id, userId: owner, locks: { dimensions: [], rules: [], colors: [] } });
    const v5 = await tasteById((await rebuildTaste(wsId, { force: true }))!);
    expect(v5!.dimensions!.lighting.rules).not.toContain("Always one candle, never daylight");
    expect(v5!.palette.some((p) => p.hex === colour.hex)).toBe(false);
  });

  it("a paused track does not rebuild on its own, and an empty one has nothing to build", async () => {
    const def = await defaultTrack(wsId);
    await setLearningPaused({ workspaceId: wsId, trackId: def.id, userId: owner, paused: true });
    expect(await rebuildTaste(wsId, {})).toBeNull();
    await setLearningPaused({ workspaceId: wsId, trackId: def.id, userId: owner, paused: false });
    const empty = await createTrack({ workspaceId: wsId, userId: owner, kind: "personal", name: "Empty" });
    expect(await rebuildTaste(wsId, { force: true, trackId: empty.id })).toBeNull();
  });

  it("a non-default track learns only from its own signals and ignores the brand kit", async () => {
    await sql()`update brand_kits set colors = ${sql().json([{ hex: "#123456", role: "primary" }] as never)} where workspace_id = ${wsId}`;
    const client = await createTrack({ workspaceId: wsId, userId: owner, kind: "client", name: "Blue client" });
    const blues: string[] = [];
    for (const hex of ["#1034a6", "#1239b0", "#0e2f9a"]) {
      const a = await addAsset(wsId, owner, { hex });
      blues.push(a);
      await recordSignal({ workspaceId: wsId, kind: "duel_win", assetId: a, userId: owner, trackId: client.id });
    }
    const hated = await addAsset(wsId, owner, { hex: "#ffff00" });
    await recordSignal({ workspaceId: wsId, kind: "duel_loss", assetId: hated, userId: owner, trackId: client.id });
    const { assets, kit } = await loadTasteSources(wsId, client);
    expect(assets.map((a) => a.id).sort()).toEqual([...blues, hated].sort());
    expect(assets.find((a) => a.id === hated)?.weightClass).toBe("rejected");
    expect(kit.colors).toEqual([]);
    const v = await tasteById((await rebuildTaste(wsId, { trackId: client.id }))!); // due without force: 3 liked images and new signals
    expect(v).toMatchObject({ version: 1, track_id: client.id, track_active: true, is_active: false, source_asset_count: 3 });
    expect(v!.palette.some((p) => p.hex === "#123456")).toBe(false);
    expect(v!.reference_asset_ids.sort()).toEqual([...blues].sort());
    // Nothing new since: not due again.
    expect(await rebuildTaste(wsId, { trackId: client.id })).toBeNull();
  });

  it("generation uses the chosen track's version and never someone else's personal track", async () => {
    const client = (await listTracks(owner, wsId)).find((t) => t.name === "Blue client")!;
    const req = (extra: Record<string, unknown>) => generateRequestSchema.parse({ workspace_id: wsId, mode: "generate", prompt: "a bottle", ...extra });
    const brand = await planGeneration(req({}), owner);
    expect(brand.tasteId).toBe((await activeTaste(wsId))!.id);
    const chosen = await planGeneration(req({ taste_track_id: client.id }), owner);
    expect(chosen.tasteId).toBe((await activeTaste(wsId, null, client.id))!.id);
    expect(chosen.trackId).toBe(client.id);
    expect((await planGeneration(req({ use_taste: false }), owner)).tasteId).toBeNull();
    const personal = await createTrack({ workspaceId: wsId, userId: owner, kind: "personal", name: "Owner only", seedFromTrackId: client.id });
    await sql()`insert into workspace_members (workspace_id, user_id, role) values (${wsId}, ${bob.id}, 'editor')`;
    await expect(planGeneration(req({ taste_track_id: personal.id }), bob.id)).rejects.toThrow(/not found/i);
    expect((await planGeneration(req({ taste_track_id: personal.id }), owner)).trackId).toBe(personal.id);
    // With no user to check against (a preview), a personal track falls back to the brand default.
    expect((await planGeneration(req({ taste_track_id: personal.id }))).trackId).toBe((await defaultTrack(wsId)).id);
    await expect(planGeneration(req({ taste_track_id: (await defaultTrack(ws)).id }), owner)).rejects.toThrow(/not found/i); // another workspace's track
  });
});

describe("prediction accuracy (A8)", () => {
  it("stores a guess, resolves it once with the first pick, and reports honestly", async () => {
    const u = await makeUser("accuracy");
    const def = await defaultTrack(u.wsId);
    expect((await predictionAccuracy(u.wsId)).sentence).toBe("Not enough picks yet (0)");
    expect(await recordPrediction({ workspaceId: u.wsId, context: "draft_rank", subjectId: "only-one", candidates: ["a"], predictedId: "a" })).toBeNull();
    expect(await recordPrediction({ workspaceId: u.wsId, context: "draft_rank", subjectId: "bad", candidates: ["a", "b"], predictedId: "z" })).toBeNull();
    for (let i = 0; i < 12; i++) {
      const id = await recordPrediction({ workspaceId: u.wsId, context: "draft_rank", subjectId: `g${i}`, candidates: ["a", "b", "c", "d"], predictedId: "a" });
      expect(id).toBeTruthy();
    }
    // The same subject cannot be predicted twice.
    expect(await recordPrediction({ workspaceId: u.wsId, context: "draft_rank", subjectId: "g0", candidates: ["a", "b"], predictedId: "b" })).toBeNull();
    for (let i = 0; i < 9; i++) expect(await resolvePrediction({ workspaceId: u.wsId, context: "draft_rank", subjectId: `g${i}`, chosenId: i < 6 ? "a" : "c", userId: u.id })).toEqual({ correct: i < 6 });
    expect((await predictionAccuracy(u.wsId)).sentence).toBe("Not enough picks yet (9)");
    // A second pick on the same set, a pick that was not an option, and another workspace's pick change nothing.
    expect(await resolvePrediction({ workspaceId: u.wsId, context: "draft_rank", subjectId: "g0", chosenId: "b" })).toBeNull();
    expect(await resolvePrediction({ workspaceId: u.wsId, context: "draft_rank", subjectId: "g9", chosenId: "zzz" })).toBeNull();
    expect(await resolvePrediction({ workspaceId: ws, context: "draft_rank", subjectId: "g9", chosenId: "a" })).toBeNull();
    expect(await resolvePrediction({ workspaceId: u.wsId, context: "draft_rank", subjectId: "g9", chosenId: "a" })).toEqual({ correct: true });
    const s = await predictionAccuracy(u.wsId, def.id);
    expect(s).toMatchObject({ resolved: 10, correct: 7, pending: 2, enough: true, chance: 0.25 });
    expect(s.sentence).toBe("Predicted your pick 7 of 10 times (70%, plus or minus 25)");
    // Per track: another track has its own record.
    const other = await createTrack({ workspaceId: u.wsId, userId: u.id, kind: "client", name: "Other" });
    expect((await predictionAccuracy(u.wsId, other.id)).resolved).toBe(0);
    // Users cannot write predictions themselves.
    await expect(asUser(u.id, (tx) => tx`insert into taste_predictions (workspace_id, track_id, context, subject_id, predicted_id) values (${u.wsId}, ${def.id}, 'draft_rank', 'forged', 'a')`)).rejects.toThrow(/permission denied|row-level security/);
    await expect(asUser(u.id, (tx) => tx`update taste_predictions set correct = true where workspace_id = ${u.wsId}`)).rejects.toThrow(/permission denied/);
  });
});

describe("reset and delete (A14)", () => {
  it("reset clears signals, ratings, predictions, versions and locks; keeps the kit and the images", async () => {
    const u = await makeUser("reset");
    const def = await defaultTrack(u.wsId);
    const a = await addAsset(u.wsId, u.id, { owned: true });
    await asUser(u.id, (tx) => tx`insert into taste_feedback (workspace_id, asset_id, user_id, rating) values (${u.wsId}, ${a}, ${u.id}, 'approved')`);
    await recordPrediction({ workspaceId: u.wsId, context: "draft_rank", subjectId: "g", candidates: ["a", "b"], predictedId: "a" });
    await rebuildTaste(u.wsId, { force: true });
    await setTrackLocks({ workspaceId: u.wsId, trackId: def.id, userId: u.id, locks: { dimensions: ["color"], rules: [], colors: [] } });
    const other = await createTrack({ workspaceId: u.wsId, userId: u.id, kind: "client", name: "Untouched", seedFromTrackId: def.id });
    await recordSignal({ workspaceId: u.wsId, kind: "export", assetId: a, userId: u.id, trackId: other.id });

    const removed = await resetTrack({ workspaceId: u.wsId, trackId: def.id, userId: u.id });
    expect(removed).toEqual({ signals: 2, versions: 1, predictions: 1 });
    const count = async (table: string, where = "") => (await sql().unsafe<{ n: number }[]>(`select count(*)::int as n from ${table} where workspace_id = $1 ${where}`, [u.wsId]))[0]!.n;
    expect(await count("taste_signals", `and track_id = '${def.id}'`)).toBe(0);
    expect(await count("taste_feedback")).toBe(0);
    expect(await count("taste_predictions")).toBe(0);
    expect(await activeTaste(u.wsId)).toBeNull();
    expect((await defaultTrack(u.wsId)).locks).toEqual({ dimensions: [], rules: [], colors: [] });
    // Kept: the track itself, the images, the brand kit, and the other track with its signal and version.
    expect(await count("assets")).toBe(1);
    expect(await count("brand_kits")).toBe(1);
    expect(await count("taste_signals", `and track_id = '${other.id}'`)).toBe(1);
    expect(await activeTaste(u.wsId, null, other.id)).not.toBeNull();
    // It can learn again from the images.
    expect(await rebuildTaste(u.wsId, { force: true })).toBeTruthy();
  });

  it("the last brand track cannot be deleted; deleting the default promotes another brand track", async () => {
    const u = await makeUser("delete");
    const def = await defaultTrack(u.wsId);
    await sql()`insert into taste_profiles (workspace_id, version, is_active, style_brief) values (${u.wsId}, 1, true, 'first brand')`;
    await expect(deleteTrack({ workspaceId: u.wsId, trackId: def.id, userId: u.id })).rejects.toThrow(/only brand profile/);
    const client = await createTrack({ workspaceId: u.wsId, userId: u.id, kind: "client", name: "Client" });
    await expect(deleteTrack({ workspaceId: u.wsId, trackId: def.id, userId: u.id })).rejects.toThrow(/only brand profile/); // a client track does not count
    await deleteTrack({ workspaceId: u.wsId, trackId: client.id, userId: u.id });
    const second = await createTrack({ workspaceId: u.wsId, userId: u.id, kind: "brand", name: "Sub-brand", seedFromTrackId: def.id });
    expect((await activeTaste(u.wsId))?.track_id).toBe(def.id);
    const res = await deleteTrack({ workspaceId: u.wsId, trackId: def.id, userId: u.id });
    expect(res.newDefaultId).toBe(second.id);
    const now = await defaultTrack(u.wsId);
    expect(now).toMatchObject({ id: second.id, is_default: true });
    // Old readers ("the workspace's active version") now get the new default's version.
    expect(await activeTaste(u.wsId)).toMatchObject({ track_id: second.id, is_active: true, style_brief: "first brand" });
    const [left] = await sql()<{ n: number }[]>`select count(*)::int as n from taste_tracks where workspace_id = ${u.wsId}`;
    expect(left!.n).toBe(1);
  });
});
