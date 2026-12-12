/**
 * The image editor against the test database, with the local image provider and the local
 * interpreter (no AI call, no cost): versions and branching, the thread, edit_accept learning,
 * protected layers verified on the stored file, "Make it more me", change background, treatments,
 * idempotent jobs, cancellation and credit accounting.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { generateRequestSchema } from "@atelier/shared";
import { serviceDb } from "@/lib/db";
import { ingestImage, loadAssetBytes } from "@/lib/assets";
import { balance } from "@/lib/credits";
import { waitForIdle } from "@/lib/jobs";
import { cancelGeneration, planGeneration, startGeneration } from "@/lib/generation";
import { readGenerations } from "@/lib/generations-read";
import { editRequestSchema, startEdit } from "@/lib/editor/edit";
import { acceptVersion, discardVersion, editorState, opsChain } from "@/lib/editor/versions";
import { createLayer, stampVersion, verifyAsset } from "@/lib/editor/protect";
import { applyTreatment, listTreatments, saveTreatment } from "@/lib/editor/treatments";
import { loadIdeas } from "@/lib/editor/ideas-load";
import { whyPanel } from "@/lib/editor/why";

process.env.LLM_PROVIDER = "local";
process.env.IMAGE_PROVIDER = "local";
process.env.EMBEDDING_PROVIDER = "local";

const sql = () => serviceDb();
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
let userId: string, viewerId: string, outsiderId: string, ws: string;
const users: string[] = [];

/** A picture with a distinct "product" (a textured block) on a plain backdrop. */
async function picture(seed: number, w = 240, h = 300): Promise<Buffer> {
  const block = Buffer.alloc(100 * 120 * 3);
  for (let i = 0; i < block.length; i++) block[i] = (i * 7919 + seed * 104729) % 200;
  return sharp({ create: { width: w, height: h, channels: 3, background: { r: 232, g: 226, b: 214 } } })
    .composite([{ input: await sharp(block, { raw: { width: 100, height: 120, channels: 3 } }).png().toBuffer(), left: 70, top: 90 }])
    .png().toBuffer();
}
async function addImage(seed: number, opts: { logo?: boolean } = {}): Promise<string> {
  const buffer = opts.logo
    ? await sharp({ create: { width: 60, height: 30, channels: 4, background: { r: 20, g: 20, b: 120, alpha: 1 } } }).png().toBuffer()
    : await picture(seed);
  const { id } = await ingestImage({ workspaceId: ws, userId, asService: true, buffer, origin: "upload", license: "owned", isBrandOwned: true, isLogo: opts.logo, skipJobs: true });
  return id;
}
const edit = (body: Record<string, unknown>) => startEdit(userId, editRequestSchema.parse({ workspace_id: ws, ...body }));
const signals = (assetId: string) => sql()<{ kind: string; meta: { how?: string } }[]>`select kind, meta from taste_signals where workspace_id = ${ws} and asset_id = ${assetId} and kind = 'edit_accept'`;
const rawOf = async (assetId: string) => {
  const [a] = await sql()<{ storage_path: string; hotlink_url: null; mime: string }[]>`select storage_path, hotlink_url, mime from assets where id = ${assetId}`;
  return sharp((await loadAssetBytes(a!)).buffer).removeAlpha().raw().toBuffer({ resolveWithObject: true });
};

beforeAll(async () => {
  const mk = async (tag: string) => {
    const [u] = await sql()<{ id: string }[]>`insert into auth.users (email) values (${`editor-${tag}-${stamp}@test.local`}) returning id`;
    users.push(u!.id);
    return u!.id;
  };
  [userId, viewerId, outsiderId] = [await mk("owner"), await mk("viewer"), await mk("outsider")];
  ws = (await sql()<{ id: string }[]>`select id from workspaces where owner_id = ${userId}`)[0]!.id;
  await sql()`insert into workspace_members (workspace_id, user_id, role) values (${ws}, ${viewerId}, 'viewer')`;
  await sql()`select adjust_credits(${ws}::uuid, 40, 'test', null, null)`;
  await sql()`update brand_kits set colors = ${sql().json([{ hex: "#1b2a4a", role: "primary" }, { hex: "#c9a15d", role: "accent" }] as never)} where workspace_id = ${ws}`;
});

afterAll(async () => {
  await waitForIdle(undefined, 60_000).catch(() => undefined);
  await sql()`delete from workspaces where owner_id = any(${users}::uuid[])`;
  await sql()`delete from auth.users where id = any(${users}::uuid[])`;
});

describe("versions, the thread and learning (D3, D15, D17)", () => {
  let original: string, v1: string, v2: string, branch: string;

  it("an instruction makes a new version under the original; the original is untouched", async () => {
    original = await addImage(1);
    const before = await rawOf(original);
    const start = await balance(ws);
    const r = await edit({ asset_id: original, instruction: "make the light warmer" });
    expect(r.status).toBe("queued");
    expect(r).toMatchObject({ credits: 1, source: "local", ops: [{ type: "light", preset: "warmer" }] });
    expect(await balance(ws)).toBe(start - 1);
    await waitForIdle(ws);
    const state = await editorState(userId, ws, original);
    expect(state.versions).toHaveLength(2);
    const [o, e] = state.versions;
    expect(o).toMatchObject({ asset_id: original, is_original: true, parent_id: null, label: "Original" });
    expect(e).toMatchObject({ parent_id: o!.id, label: "Light: warmer", is_original: false });
    expect([e!.width, e!.height]).toEqual([240, 300]);
    v1 = e!.asset_id;
    expect((await rawOf(original)).data.equals(before.data)).toBe(true);
    expect(await balance(ws)).toBe(start - 1);
  });

  it("keeps the conversation with the image: what was asked, what was understood, and by whom", async () => {
    const { messages } = await editorState(userId, ws, v1);
    expect(messages.map((m) => [m.role, m.source])).toEqual([["user", "local"], ["assistant", "local"]]);
    expect(messages[0]!.body).toBe("make the light warmer");
    expect(messages[1]!.version_id).toBeTruthy();
    expect(messages[1]!.body).toMatch(/^Basic reading of your instruction/);
  });

  it("editing further from an edit accepts it once (edit_accept, how: continue)", async () => {
    expect(await signals(v1)).toHaveLength(0);
    await edit({ asset_id: v1, instruction: "remove the cup" });
    await waitForIdle(ws);
    expect((await signals(v1)).map((s) => s.meta.how)).toEqual(["continue"]);
    const state = await editorState(userId, ws, v1);
    v2 = state.versions.find((v) => v.label === "Remove the cup")!.asset_id;
    expect(state.versions.find((v) => v.asset_id === v2)!.parent_id).toBe(state.versions.find((v) => v.asset_id === v1)!.id);
    // A second edit from v1 does not record it again.
    await edit({ asset_id: v1, ops: [{ type: "grade", strength: 0.5 }] });
    expect(await signals(v1)).toHaveLength(1);
  });

  it("going back to the original and editing it starts a branch", async () => {
    // (A grade, because the local image provider ignores the instruction: two AI edits of one image would be the same file.)
    const r = await edit({ asset_id: original, ops: [{ type: "grade", strength: 0.3 }] });
    expect(r.source).toBe("tool");
    const state = await editorState(userId, ws, v2);
    const root = state.versions.find((v) => v.is_original)!;
    const children = state.versions.filter((v) => v.parent_id === root.id);
    expect(children.map((c) => c.label).sort()).toEqual(["Grade 30%", "Light: warmer"]);
    branch = children.find((c) => c.label === "Grade 30%")!.id;
    expect(await signals(original)).toHaveLength(0); // the original is never "accepted"
    expect(await opsChain(ws, v2)).toEqual([[{ type: "light", preset: "warmer", text: "make the light warmer" }], [{ type: "remove", target: "the cup" }]]);
  });

  it("keeping an edit records edit_accept once; discarding records nothing", async () => {
    const state = await editorState(userId, ws, original);
    const keep = state.versions.find((v) => v.asset_id === v2)!;
    expect(await acceptVersion({ workspaceId: ws, versionId: keep.id, userId, how: "keep" })).toMatchObject({ accepted: true });
    expect(await acceptVersion({ workspaceId: ws, versionId: keep.id, userId, how: "export" })).toMatchObject({ accepted: false });
    expect((await signals(v2)).map((s) => s.meta.how)).toEqual(["keep"]);
    const [{ n: beforeDiscard }] = await sql()<{ n: number }[]>`select count(*)::int as n from taste_signals where workspace_id = ${ws}`;
    await discardVersion(userId, ws, branch);
    const [{ n: afterDiscard }] = await sql()<{ n: number }[]>`select count(*)::int as n from taste_signals where workspace_id = ${ws}`;
    expect(afterDiscard).toBe(beforeDiscard);
    expect((await editorState(userId, ws, original)).versions.some((v) => v.id === branch)).toBe(false);
    await expect(discardVersion(userId, ws, keep.id)).rejects.toThrow(/has not been kept/);
    await expect(discardVersion(viewerId, ws, state.versions[1]!.id)).rejects.toThrow();
  });

  it("is private to the workspace, and viewers can read but not edit", async () => {
    await expect(editorState(outsiderId, ws, original)).rejects.toThrow(/not found/i);
    expect((await editorState(viewerId, ws, original)).versions.length).toBeGreaterThan(1);
  });
});

describe("local tools cost nothing (D9, D24)", () => {
  it("grade toward the palette is instant, free and saved as a version", async () => {
    const img = await addImage(2);
    const start = await balance(ws);
    const r = await edit({ asset_id: img, ops: [{ type: "grade", strength: 0.8 }] });
    expect(r.status).toBe("done");
    expect(await balance(ws)).toBe(start);
    if (r.status !== "done") return;
    expect(r.version.label).toBe("Grade 80%");
    const a = await rawOf(img), b = await rawOf(r.version.asset_id);
    expect([b.info.width, b.info.height]).toEqual([a.info.width, a.info.height]);
    expect(b.data.equals(a.data)).toBe(false);
  });
  it("text layers are rendered as type and saved as a version", async () => {
    const img = await addImage(3);
    const r = await edit({ asset_id: img, ops: [{ type: "text", layers: [{ id: "t1", text: "Open late", x: 0.5, y: 0.12, size: 0.08, color: "#101010", font: "Fraunces", weight: 700 }] }] });
    expect(r).toMatchObject({ status: "done", credits: 0, label: "Text" });
  });
  it("asks for a selection before a selection edit, and refuses mixed steps plainly", async () => {
    const img = await addImage(4);
    await expect(edit({ asset_id: img, ops: [{ type: "remove", selected: true }] })).rejects.toThrow(/Mark the area first/);
    await expect(edit({ asset_id: img, ops: [{ type: "upscale", factor: 2 }, { type: "light", preset: "softer" }] })).rejects.toThrow(/on its own/);
  });
  it("a box selection becomes an inpaint with a mask of the image's size (D4, D6)", async () => {
    const img = await addImage(5);
    const r = await edit({ asset_id: img, ops: [{ type: "remove", selected: true }], selection: { box: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } } });
    expect(r.status).toBe("queued");
    await waitForIdle(ws);
    const [g] = await sql()<{ kind: string; status: string; params: { has_mask: boolean } }[]>`select kind, status, params from generations where id = ${(r as { generation_id: string }).generation_id}`;
    expect(g).toMatchObject({ kind: "inpaint", status: "done" });
    expect(g!.params.has_mask).toBe(true);
    // Outside the box nothing changed (the local inpaint only touches the mask).
    const state = await editorState(userId, ws, img);
    const a = await rawOf(img), b = await rawOf(state.versions[1]!.asset_id);
    const px = (d: Buffer, x: number, y: number) => [...d.subarray((y * 240 + x) * 3, (y * 240 + x) * 3 + 3)];
    expect(px(b.data, 200, 250)).toEqual(px(a.data, 200, 250));
  });
});

describe("expansion still works from the editor (D7)", () => {
  it("expands to another format at the exact size, as a new version", async () => {
    const img = await addImage(30);
    const r = await edit({ asset_id: img, ops: [{ type: "expand", size_preset: "story" }] });
    expect(r).toMatchObject({ status: "queued", credits: 1 });
    await waitForIdle(ws);
    const state = await editorState(userId, ws, img);
    expect(state.versions[1]).toMatchObject({ label: "Expand", width: 1080, height: 1920 });
  });
});

describe("protected layers (D16, F4, F5)", () => {
  let img: string, logo: string;
  it("protects the product: after an edit those pixels are byte-identical to the original", async () => {
    img = await addImage(6);
    const layer = await createLayer(userId, { workspaceId: ws, assetId: img, kind: "product" });
    expect(layer.opaque_pixels).toBeGreaterThan(100 * 120 * 0.8);
    await edit({ asset_id: img, ops: [{ type: "light", preset: "golden_hour" }] });
    await waitForIdle(ws);
    const state = await editorState(userId, ws, img);
    const v = state.versions[1]!;
    expect(v.protection).toMatchObject({ verified: true, changed: 0, layers: [{ kind: "product" }] });
    const a = await rawOf(img), b = await rawOf(v.asset_id);
    const px = (d: Buffer, x: number, y: number) => [...d.subarray((y * 240 + x) * 3, (y * 240 + x) * 3 + 3)];
    expect(px(b.data, 120, 150)).toEqual(px(a.data, 120, 150)); // inside the product
    expect(px(b.data, 10, 10)).not.toEqual(px(a.data, 10, 10)); // the backdrop was edited
    expect(await verifyAsset(ws, v.asset_id)).toMatchObject({ protected: true, verified: true, changed: 0 });
  });
  it("adds the logo from the original file as a locked layer, visible at once and kept through edits", async () => {
    await expect(createLayer(userId, { workspaceId: ws, assetId: img, kind: "logo" })).rejects.toThrow(/Add your logo/);
    logo = await addImage(0, { logo: true });
    await sql()`update brand_kits set logo_asset_id = ${logo} where workspace_id = ${ws}`;
    await createLayer(userId, { workspaceId: ws, assetId: img, kind: "logo" });
    const stamped = await stampVersion(userId, ws, img, "Logo added");
    expect(stamped.protection).toMatchObject({ verified: true });
    const b = await rawOf(stamped.asset_id);
    // The default box is bottom right; its centre carries the logo's exact colour.
    const cx = Math.round((0.76 + 0.09) * 240), cy = Math.round((0.84 + 0.05) * 300);
    expect([...b.data.subarray((cy * 240 + cx) * 3, (cy * 240 + cx) * 3 + 3)]).toEqual([20, 20, 120]);
    await edit({ asset_id: stamped.asset_id, ops: [{ type: "light", preset: "cooler" }] });
    await waitForIdle(ws);
    const state = await editorState(userId, ws, img);
    const last = state.versions[state.versions.length - 1]!;
    expect(last.protection).toMatchObject({ verified: true, changed: 0 });
    expect(last.protection!.layers.map((l) => l.kind).sort()).toEqual(["logo", "product"]);
    const c = await rawOf(last.asset_id);
    expect([...c.data.subarray((cy * 240 + cx) * 3, (cy * 240 + cx) * 3 + 3)]).toEqual([20, 20, 120]);
  });
  it("says so, rather than pretending, when a step changes the size", async () => {
    const r = await edit({ asset_id: img, ops: [{ type: "upscale", factor: 2 }] });
    expect(r.credits).toBe(2);
    await waitForIdle(ws);
    const state = await editorState(userId, ws, img);
    const up = state.versions.find((v) => v.label === "Upscale 2×")!;
    expect(up.protection).toMatchObject({ verified: false });
    expect(up.protection!.skipped).toMatch(/changed the image size/);
    expect((await verifyAsset(ws, up.asset_id)).verified).toBe(false);
  });
  it("reports an image without layers as not protected", async () => {
    expect(await verifyAsset(ws, await addImage(7))).toMatchObject({ protected: false, verified: false });
  });
});

describe("Make it more me (D1) and change background (D5)", () => {
  it("costs 1 credit, renders candidates, ranks them, and records the final choice only", async () => {
    const img = await addImage(8);
    const start = await balance(ws);
    const r = await edit({ asset_id: img, ops: [{ type: "restyle" }] });
    expect(r).toMatchObject({ status: "queued", credits: 1, label: "More me" });
    await waitForIdle(ws);
    expect(await balance(ws)).toBe(start - 1);
    const [g] = await readGenerations(userId, { id: (r as { generation_id: string }).generation_id });
    expect(g!.status).toBe("done");
    expect(g!.credits_used).toBe(1);
    expect(g!.editor).toMatchObject({ root_asset_id: img, label: "More me", candidates: 2 });
    expect(g!.outputs.length).toBeGreaterThanOrEqual(1);
    expect(g!.outputs.length).toBeLessThanOrEqual(2);
    const scores = g!.outputs.map((o) => o.brand_match ?? 0);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores); // best first
    const state = await editorState(userId, ws, img);
    const candidates = state.versions.filter((v) => !v.is_original);
    expect(candidates.length).toBe(g!.outputs.length);
    expect(await signals(candidates[0]!.asset_id)).toHaveLength(0); // nothing learned until one is kept
    await acceptVersion({ workspaceId: ws, versionId: candidates[0]!.id, userId, how: "keep" });
    expect(await signals(candidates[0]!.asset_id)).toHaveLength(1);
  });
  it("changes the background by cut-out and composite, at the source size, for 1 credit", async () => {
    const img = await addImage(9);
    const r = await edit({ asset_id: img, instruction: "change the background to a marble counter" });
    expect(r).toMatchObject({ status: "queued", credits: 1, ops: [{ type: "background", description: "a marble counter" }] });
    await waitForIdle(ws);
    const state = await editorState(userId, ws, img);
    expect(state.versions[1]).toMatchObject({ label: "New background", width: 240, height: 300 });
    expect(state.pending_generation_id).toBeNull();
  });
});

describe("treatments (D19)", () => {
  it("saves the repeatable steps of a version and applies them to other images", async () => {
    const img = await addImage(10);
    await edit({ asset_id: img, ops: [{ type: "light", preset: "softer" }] });
    await waitForIdle(ws);
    const v = (await editorState(userId, ws, img)).versions[1]!;
    const g = await edit({ asset_id: v.asset_id, ops: [{ type: "grade", strength: 0.6 }] });
    const t = await saveTreatment(userId, { workspace_id: ws, name: "Soft and graded", asset_id: (g as { version: { asset_id: string } }).version.asset_id });
    expect(t).toMatchObject({ credits_per_image: 1, summary: "Light: softer → Grade 60%" });
    expect((await listTreatments(viewerId, ws)).map((x) => x.name)).toContain("Soft and graded");
    const targets = [await addImage(11), await addImage(12)];
    const start = await balance(ws);
    const runs = await Promise.all(targets.map((assetId) => applyTreatment(userId, { workspaceId: ws, treatmentId: t.id, assetId })));
    expect(runs.every((r) => r.status === "queued" && r.credits === 1)).toBe(true);
    await waitForIdle(ws);
    expect(await balance(ws)).toBe(start - 2);
    for (const assetId of targets) {
      const s = await editorState(userId, ws, assetId);
      expect(s.versions).toHaveLength(2);
      expect(s.versions[1]!.label).toBe("Light: softer +1");
    }
    await expect(saveTreatment(userId, { workspace_id: ws, name: "Empty", asset_id: await addImage(13) })).rejects.toThrow(/no steps/);
  });
});

describe("jobs: idempotency, cancellation, credits", () => {
  it("the same idempotency key returns the first generation and charges once", async () => {
    const start = await balance(ws);
    const req = generateRequestSchema.parse({ workspace_id: ws, mode: "generate", prompt: "a loaf on linen", num_outputs: 2, idempotency_key: `idem-${stamp}` });
    const [a, b] = await Promise.all([startGeneration(userId, req), startGeneration(userId, req)]);
    const c = await startGeneration(userId, req);
    expect(new Set([a.generationId, b.generationId, c.generationId]).size).toBe(1);
    expect([a.repeated, b.repeated].filter(Boolean)).toHaveLength(1);
    expect(c.repeated).toBe(true);
    expect(await balance(ws)).toBe(start - 2);
    await waitForIdle(ws);
    expect(await balance(ws)).toBe(start - 2);
  });
  it("cancelling refunds the reservation once and the job leaves nothing behind", async () => {
    const start = await balance(ws);
    const [g] = await sql()<{ id: string }[]>`
      insert into generations (workspace_id, user_id, kind, prompt, final_prompt, model, width, height, num_outputs, credits_used, params)
      values (${ws}, ${userId}, 'generate', 'x', 'x', 'local-generate', 512, 512, 3, 3, ${sql().json({ mode: "generate", quality: "final" } as never)}) returning id`;
    await sql()`select adjust_credits(${ws}::uuid, -3, 'reserve:generate', ${g!.id}::uuid, null)`;
    expect(await cancelGeneration(ws, g!.id)).toBe(true);
    expect(await cancelGeneration(ws, g!.id)).toBe(false);
    expect(await balance(ws)).toBe(start);
    const { runGeneration } = await import("@/lib/generation");
    await runGeneration(g!.id);
    const [after] = await sql()<{ status: string; error: string; output_asset_ids: string[]; credits_used: number }[]>`select status, error, output_asset_ids, credits_used from generations where id = ${g!.id}`;
    expect(after).toMatchObject({ status: "failed", error: "Cancelled", output_asset_ids: [], credits_used: 0 });
    expect(await balance(ws)).toBe(start);
  });
  it("the plan states the model, the reason and the most it can cost", async () => {
    const p = await planGeneration(generateRequestSchema.parse({ workspace_id: ws, mode: "generate", prompt: "a loaf on linen", num_outputs: 4, creativity: 90 }), userId);
    expect(p).toMatchObject({ credits: 4, maxCredits: 4, creativity: 90, model: "local-generate" });
    expect(p.route.reason).toMatch(/final quality/);
    expect(p.assembled.finalPrompt).toMatch(/Direction: Treat the brand rules above as a starting point/);
  });
  it("reference roles are named in the compiled prompt (D10, D18)", async () => {
    const [light, comp] = [await addImage(14), await addImage(15)];
    const p = await planGeneration(generateRequestSchema.parse({
      workspace_id: ws, mode: "references", prompt: "", reference_asset_ids: [light, comp],
      reference_roles: [{ asset_id: light, role: "light", strength: 85 }, { asset_id: comp, role: "composition", strength: 50 }],
    }), userId);
    expect(p.assembled.finalPrompt).toMatch(/Reference roles: attached image 1 supplies the lighting.*\(follow it closely\).*attached image 2 supplies the composition.*\(follow it clearly\)/);
    expect(p.assembled.sections.some((s) => s.label === "Reference roles")).toBe(true);
  });
});

describe("ideas and Why?", () => {
  it("offers 4 to 6 one-tap ideas, with recent work first", async () => {
    const { ideas } = await loadIdeas(userId, ws);
    expect(ideas.length).toBeGreaterThanOrEqual(4);
    expect(ideas.length).toBeLessThanOrEqual(6);
    expect(ideas[0]).toMatchObject({ basis: "recent", text: "A loaf on linen, a new angle" });
  });
  it("answers honestly when there is no taste to compare with, and labels the source", async () => {
    const w = await whyPanel(userId, { workspaceId: ws, assetId: await addImage(16) });
    expect(w.source).toBe("local");
    expect(w.score).toBeNull();
    expect(w.fix_instruction).toBeNull();
    await expect(whyPanel(outsiderId, { workspaceId: ws, assetId: await addImage(17) })).rejects.toThrow(/not found/i);
  });
});
