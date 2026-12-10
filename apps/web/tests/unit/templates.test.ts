import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { serviceDb } from "@/lib/db";
import { ingestImage } from "@/lib/assets";
import { listTemplates, instantiateTemplate, remapSnapshot } from "@/lib/templates";

const sql = () => serviceDb();
const users: string[] = [];
const workspaces: string[] = [];
let showcaseWs = "";
let userB = "";
let wsB = "";
let templateId = "";
const ids: Record<string, string> = {};

async function makeUser(tag: string) {
  const [u] = await sql()<{ id: string }[]>`insert into auth.users (email) values (${`${tag}-${Date.now()}@test.local`}) returning id`;
  const [w] = await sql()<{ id: string }[]>`select id from workspaces where owner_id = ${u!.id}`;
  users.push(u!.id);
  workspaces.push(w!.id);
  return { userId: u!.id, wsId: w!.id };
}
const png = (r: number, g: number, b: number) =>
  sharp({ create: { width: 64, height: 48, channels: 3, background: { r, g, b } } }).png().toBuffer();

beforeAll(async () => {
  const a = await makeUser("showcase");
  showcaseWs = a.wsId;
  await sql()`update workspaces set opt_in_showcase = true where id = ${showcaseWs}`;
  const common = { workspaceId: showcaseWs, userId: a.userId, asService: true, skipJobs: true } as const;
  ids.cc0 = (await ingestImage({ ...common, buffer: await png(200, 80, 40), origin: "stock_openverse", license: "cc0",
    sourceUrl: "https://example.org/cc0.jpg", sourcePageUrl: "https://example.org/cc0", attributionText: "Photo by A (CC0)" })).id;
  ids.owned = (await ingestImage({ ...common, buffer: await png(40, 80, 200), origin: "upload", license: "owned", isBrandOwned: true })).id;
  ids.saved = (await ingestImage({ ...common, buffer: await png(40, 200, 80), origin: "extension", license: "third_party_saved",
    sourceUrl: "https://someone-else.example/x.jpg" })).id;
  const [b] = await sql()<{ id: string }[]>`insert into boards (workspace_id, name, is_template, template_category, created_by)
    values (${showcaseWs}, 'Warm launch', true, 'launch', ${a.userId}) returning id`;
  templateId = b!.id;
  for (const id of [ids.cc0, ids.owned, ids.saved]) {
    await sql()`insert into board_items (board_id, kind, asset_id, w, h) values (${templateId}, 'image', ${id}, 200, 200)`;
  }
  await sql()`insert into board_items (board_id, kind, note) values (${templateId}, 'note', 'Lead with the product')`;
  const b2 = await makeUser("user");
  userB = b2.userId;
  wsB = b2.wsId;
});

afterAll(async () => {
  for (const w of workspaces) await sql()`delete from workspaces where id = ${w}`;
  for (const u of users) await sql()`delete from auth.users where id = ${u}`;
});

describe("template gallery", () => {
  it("lists showcase templates with only CC0 / owned / generated images", async () => {
    const list = await listTemplates(userB);
    const t = list.find((x) => x.id === templateId);
    expect(t).toBeDefined();
    expect(t!.image_count).toBe(2); // the saved web image is never shown
    expect(t!.own).toBe(false);
  });

  it("copies CC0 with its licence and showcase images as private references", async () => {
    const out = await instantiateTemplate({ userId: userB, workspaceId: wsB, templateId });
    expect(out.copied).toBe(2);
    const rows = await sql()<{ license: string; origin: string; allow_ai_training: boolean; source_url: string | null; attribution_text: string | null }[]>`
      select license, origin, allow_ai_training, source_url, attribution_text from assets where workspace_id = ${wsB} order by license`;
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.origin === "template" && !r.allow_ai_training)).toBe(true);
    const cc0 = rows.find((r) => r.license === "cc0")!;
    expect(cc0.source_url).toBe("https://example.org/cc0.jpg");
    expect(cc0.attribution_text).toBe("Photo by A (CC0)");
    const ref = rows.find((r) => r.license === "third_party_saved")!;
    expect(ref.attribution_text).toContain("Warm launch");
    const items = await sql()<{ n: number }[]>`select count(*)::int as n from board_items where board_id = ${out.boardId} and asset_id is not null`;
    expect(items[0]!.n).toBe(2);
    const [uses] = await sql()<{ template_uses: number }[]>`select template_uses from boards where id = ${templateId}`;
    expect(uses!.template_uses).toBe(1);
  });

  it("disappears when the workspace opts out", async () => {
    await sql()`update workspaces set opt_in_showcase = false where id = ${showcaseWs}`;
    expect((await listTemplates(userB)).some((t) => t.id === templateId)).toBe(false);
    await expect(instantiateTemplate({ userId: userB, workspaceId: wsB, templateId })).rejects.toThrow(/not found/i);
    await sql()`update workspaces set opt_in_showcase = true where id = ${showcaseWs}`;
  });

  it("remaps image shapes and drops what wasn't copied", () => {
    const snap = {
      schema: {},
      store: {
        "shape:a": { typeName: "shape", type: "atelier-image", id: "shape:a", props: { assetId: "old1", w: 1, h: 1 } },
        "shape:b": { typeName: "shape", type: "atelier-image", id: "shape:b", props: { assetId: "gone", w: 1, h: 1 } },
        "shape:c": { typeName: "shape", type: "atelier-slot", id: "shape:c", props: { generationId: "g" } },
        "shape:d": { typeName: "shape", type: "atelier-note", id: "shape:d", props: { text: "hi" } },
      },
    };
    const out = remapSnapshot(snap, new Map([["old1", "new1"]])) as { store: Record<string, { props: { assetId?: string } }> };
    expect(Object.keys(out.store).sort()).toEqual(["shape:a", "shape:d"]);
    expect(out.store["shape:a"]!.props.assetId).toBe("new1");
  });
});
