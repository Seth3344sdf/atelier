/**
 * Creative boards against the test database: conflict-safe saves, private boards, bin and restore,
 * duplicate, folders, favourites, comments and votes, sharing and export (third-party images never
 * leave), the ideas with the local (no-AI) path, search and recommendations.
 * Runs with local providers, so it costs nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import JSZip from "jszip";
import { serviceDb } from "@/lib/db";
import { ingestImage } from "@/lib/assets";
import { waitForIdle } from "@/lib/jobs";
import { BoardConflictError, getBoard, listBoards, saveBoard } from "@/lib/boards";
import { resolvePublicLink } from "@/lib/reviews/links";
import { boardBrief, boardDuplicates, boardGaps, boardIdentity, clip, describeBoard, organiseBoard, sanitizeGroups } from "@/lib/board/ideas";
import { boardContrast, boardRecommendations, dismissRecommendation, searchByDescription, searchByImage } from "@/lib/board/discover";
import { addComment, extractMentions, listSocial, resolveComment, toggleVote } from "@/lib/board/social";
import { createFolder, deleteFolder, duplicateBoard, exportBoardPng, exportBoardZip, exportFrame, folderDepth, folderMoveProblem, listFolders, setFavourite, shareBoard, updateFolder } from "@/lib/board/manage";
import { dhash } from "@/lib/board/data";
import { hamming } from "@/lib/board/insight";

process.env.LLM_PROVIDER = "local";
process.env.IMAGE_PROVIDER = "local";
process.env.EMBEDDING_PROVIDER = "local";

const sql = () => serviceDb();
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
const users: string[] = [];
let alice: string, bob: string, vic: string, ws: string;
let board: string;
const owned: string[] = [];
let saved: string; // a third-party saved web image
let twin: string; // the first owned image, resized: a near duplicate

async function makeUser(tag: string) {
  const [u] = await sql()<{ id: string }[]>`insert into auth.users (email) values (${`boards-${tag}-${stamp}@test.local`}) returning id`;
  users.push(u!.id);
  return u!.id;
}
/** A picture with real structure (two blocks and a stripe), so hashes and embeddings differ between pictures. */
const picture = (seed: number, size = 240) => {
  const c = (n: number) => ({ r: (seed * 67 + n * 91) % 256, g: (seed * 131 + n * 37) % 256, b: (seed * 29 + n * 173) % 256 });
  const block = (w: number, h: number, n: number) => sharp({ create: { width: w, height: h, channels: 3, background: c(n) } }).png().toBuffer();
  return (async () => sharp({ create: { width: size, height: size, channels: 3, background: c(0) } })
    .composite([
      { input: await block(Math.round(size * (0.2 + (seed % 5) * 0.12)), Math.round(size / 2), 1), left: 0, top: (seed % 3) * Math.round(size / 6) },
      { input: await block(Math.round(size / 3), Math.round(size * (0.15 + (seed % 4) * 0.15)), 2), left: Math.round(size / 2), top: Math.round(size / 4) },
    ]).jpeg({ quality: 92 }).toBuffer())();
};
const items = (ids: string[]) => ids.map((id, i) => ({ shape_id: `shape:${i}-${id.slice(0, 8)}`, kind: "image" as const, asset_id: id, x: (i % 4) * 260, y: Math.floor(i / 4) * 260, w: 240, h: 240, rotation: 0, z: i }));
const save = (userId: string, ids: string[], extra: Record<string, unknown> = {}) => saveBoard(userId, board, { snapshot: { n: ids.length }, items: items(ids), materialized: [], force: false, ...extra });

beforeAll(async () => {
  alice = await makeUser("alice");
  bob = await makeUser("bob");
  vic = await makeUser("vic");
  ws = (await sql()<{ id: string }[]>`select id from workspaces where owner_id = ${alice}`)[0]!.id;
  await sql()`update workspaces set plan = 'team' where id = ${ws}`;
  await sql()`insert into workspace_members (workspace_id, user_id, role) values (${ws}, ${bob}, 'editor'), (${ws}, ${vic}, 'viewer')`;
  await sql()`update profiles set full_name = 'Bob Stone' where id = ${bob}`;
  for (let i = 1; i <= 5; i++) {
    owned.push((await ingestImage({ workspaceId: ws, userId: alice, buffer: await picture(i), origin: "upload", license: "owned", isBrandOwned: true, caption: `owned picture ${i}`, tags: i < 4 ? ["portrait", "warm"] : ["flower"] })).id);
  }
  saved = (await ingestImage({ workspaceId: ws, userId: alice, buffer: await picture(9), origin: "extension", license: "third_party_saved", sourcePageUrl: "https://example.com/post", caption: "saved from the web" })).id;
  twin = (await ingestImage({ workspaceId: ws, userId: alice, buffer: await sharp(await picture(1)).resize(180, 180).jpeg({ quality: 70 }).toBuffer(), origin: "upload", license: "owned", caption: "owned picture 1 again" })).id;
  await waitForIdle();
  board = (await sql()<{ id: string }[]>`insert into boards (workspace_id, name, created_by, is_moodboard) values (${ws}, ${`Store board ${stamp}`}, ${alice}, true) returning id`)[0]!.id;
}, 120_000);

afterAll(async () => {
  await sql()`delete from workspaces where owner_id = any(${users}::uuid[])`;
  await sql()`delete from auth.users where id = any(${users}::uuid[])`;
});

describe("saving without silent overwrites", () => {
  it("bumps the revision and refuses a save from an older revision", async () => {
    const first = await save(alice, owned.slice(0, 2), { base_revision: 0 });
    expect(first.revision).toBe(1);
    // Bob loaded revision 1 and saves; Alice, still on revision 1, must not overwrite him.
    expect((await save(bob, owned.slice(0, 3), { base_revision: 1 })).revision).toBe(2);
    await expect(save(alice, owned.slice(0, 1), { base_revision: 1 })).rejects.toBeInstanceOf(BoardConflictError);
    expect((await getBoard(alice, board)).board.tldraw_snapshot).toEqual({ n: 3 });
    // "Keep my version" forces it through; a save without a base revision (older clients) still works.
    expect((await save(alice, owned.slice(0, 1), { base_revision: 1, force: true })).revision).toBe(3);
    expect((await save(alice, [...owned, saved, twin])).revision).toBe(4);
    expect((await getBoard(alice, board)).board.revision).toBe(4);
  });
  it("a viewer cannot save", async () => {
    await expect(save(vic, owned.slice(0, 1))).rejects.toThrow();
    expect((await getBoard(alice, board)).board.revision).toBe(4);
  });
});

describe("private boards, bin, archive, duplicate", () => {
  it("a private board is invisible to other members, in lists and by id", async () => {
    const [p] = await sql()<{ id: string }[]>`insert into boards (workspace_id, name, created_by, visibility) values (${ws}, 'Only Alice', ${alice}, 'private') returning id`;
    expect((await listBoards(alice, ws)).some((b) => b.id === p!.id && b.visibility === "private")).toBe(true);
    expect((await listBoards(bob, ws)).some((b) => b.id === p!.id)).toBe(false);
    await expect(getBoard(bob, p!.id)).rejects.toThrow(/not found/i);
    await expect(describeBoard(bob, p!.id)).rejects.toThrow(/not found/i);
    await expect(shareBoard(bob, p!.id, {})).rejects.toThrow(/not found/i);
  });
  it("archive and bin move a board between lists; restore brings it back", async () => {
    const [b] = await sql()<{ id: string }[]>`insert into boards (workspace_id, name, created_by) values (${ws}, 'Movable', ${alice}) returning id`;
    const inList = async (scope: "active" | "archived" | "bin") => (await listBoards(alice, ws, scope)).some((x) => x.id === b!.id);
    await sql()`update boards set archived_at = now() where id = ${b!.id}`;
    expect([await inList("active"), await inList("archived"), await inList("bin")]).toEqual([false, true, false]);
    await sql()`update boards set deleted_at = now() where id = ${b!.id}`;
    expect([await inList("active"), await inList("archived"), await inList("bin")]).toEqual([false, false, true]);
    await expect(saveBoard(alice, b!.id, { snapshot: {}, items: [], materialized: [], force: false })).rejects.toThrow(/not found/i);
    await sql()`update boards set deleted_at = null, archived_at = null where id = ${b!.id}`;
    expect(await inList("active")).toBe(true);
  });
  it("duplicate copies the layout and items into a new board owned by the caller", async () => {
    const copy = await duplicateBoard(bob, board);
    const got = await getBoard(bob, copy.id);
    expect(got.board.name).toMatch(/\(copy\)$/);
    expect(got.board.created_by).toBe(bob);
    expect(got.board.revision).toBe(0);
    expect(got.assets.length).toBe(7);
    await expect(duplicateBoard(vic, board)).rejects.toThrow();
  });
  it("lists the chosen cover first", async () => {
    await sql()`update boards set cover_asset_id = ${owned[3]!} where id = ${board}`;
    const me = (await listBoards(alice, ws)).find((b) => b.id === board)!;
    expect(me.cover_urls).toHaveLength(4);
    expect(me.item_count).toBe(7);
  });
});

describe("folders and favourites", () => {
  it("nests folders, refuses loops and too much depth, and keeps boards when a folder is deleted", async () => {
    const a = await createFolder(alice, { workspace_id: ws, name: "Clients" });
    const b = await createFolder(bob, { workspace_id: ws, name: "Acme", parent_id: a.id });
    const c = await createFolder(alice, { workspace_id: ws, name: "2027", parent_id: b.id });
    const all = await listFolders(vic, ws);
    expect(folderDepth(all, c.id)).toBe(3);
    expect(folderMoveProblem(all, a.id, c.id)).toMatch(/inside one of its own/);
    expect(folderMoveProblem(all, a.id, a.id)).toMatch(/inside itself/);
    await expect(updateFolder(alice, ws, a.id, { parent_id: c.id })).rejects.toThrow(/inside one of its own/);
    const d = await createFolder(alice, { workspace_id: ws, name: "Spring", parent_id: c.id });
    await expect(createFolder(alice, { workspace_id: ws, name: "Too deep", parent_id: d.id })).rejects.toThrow(/4 levels/);
    await expect(createFolder(vic, { workspace_id: ws, name: "Viewer" })).rejects.toThrow();
    await sql()`update boards set folder_id = ${b.id} where id = ${board}`;
    await deleteFolder(alice, ws, a.id);
    expect(await listFolders(alice, ws)).toHaveLength(0);
    expect((await getBoard(alice, board)).board.folder_id).toBeNull();
  });
  it("favourites belong to one person", async () => {
    await setFavourite(vic, board, true);
    expect((await listBoards(vic, ws)).find((b) => b.id === board)!.favourite).toBe(true);
    expect((await listBoards(alice, ws)).find((b) => b.id === board)!.favourite).toBe(false);
    await setFavourite(vic, board, false);
    expect((await listBoards(vic, ws)).find((b) => b.id === board)!.favourite).toBe(false);
  });
});

describe("comments and votes (C22)", () => {
  it("finds @mentions by member name, longest name first", () => {
    const members = [{ user_id: "1", name: "Ana" }, { user_id: "2", name: "Ana Maria" }, { user_id: "3", name: "Bob Stone" }];
    expect(extractMentions("hello @Ana Maria and @bob stone!", members).sort()).toEqual(["2", "3"]);
    expect(extractMentions("mail ana@example.com, @Anabel", members)).toEqual([]);
  });
  it("threads, mentions, resolve and per-image votes", async () => {
    const top = await addComment(vic, board, ws, { body: "Too dark? @Bob Stone", asset_id: owned[0]!, mentions: [] });
    await addComment(bob, board, ws, { body: "Agreed", parent_id: top.id, mentions: [] });
    await addComment(alice, board, ws, { body: "About the whole board", mentions: [] });
    await expect(addComment(alice, board, ws, { body: "x", asset_id: "00000000-0000-4000-8000-000000000000", mentions: [] })).rejects.toThrow(/not on this board/);
    let s = await listSocial(alice, board, ws);
    expect(s.comments).toHaveLength(3);
    const first = s.comments.find((c) => c.id === top.id)!;
    expect(first.mentions).toEqual([bob]);
    expect(first.author_name).toMatch(/boards-vic/);
    expect(s.comments.find((c) => c.parent_id === top.id)!.asset_id).toBe(owned[0]);
    await resolveComment(bob, board, top.id, true);
    expect((await listSocial(alice, board, ws)).comments.find((c) => c.id === top.id)!.resolved_at).not.toBeNull();
    expect((await listBoards(alice, ws)).find((b) => b.id === board)!.comment_count).toBe(1);

    expect(await toggleVote(vic, board, owned[1]!)).toEqual({ voted: true, count: 1 });
    expect(await toggleVote(bob, board, owned[1]!)).toEqual({ voted: true, count: 2 });
    expect(await toggleVote(vic, board, owned[1]!)).toEqual({ voted: false, count: 1 });
    s = await listSocial(vic, board, ws);
    expect(s.votes[owned[1]!]).toEqual({ count: 1, mine: false });
    expect((await listSocial(bob, board, ws)).votes[owned[1]!]!.mine).toBe(true);
    expect(s.members.map((m) => m.name)).toContain("Bob Stone");
  });
});

describe("sharing and export keep third-party images inside (C11)", () => {
  it("a share link carries the board's shareable images only", async () => {
    const link = await shareBoard(alice, board, {});
    expect(link.shared).toBe(6);
    expect(link.left_out).toBe(1);
    const token = link.url.split("/").pop()!;
    const pub = await resolvePublicLink(token);
    expect(pub!.asset_ids).not.toContain(saved);
    expect(pub!.asset_ids).toHaveLength(6);
    expect(pub!.allow_decisions).toBe(false);
    await expect(shareBoard(vic, board, {})).rejects.toThrow();
  });
  it("refuses to share a board with nothing shareable", async () => {
    const [b] = await sql()<{ id: string }[]>`insert into boards (workspace_id, name, created_by) values (${ws}, 'Refs only', ${alice}) returning id`;
    await sql()`insert into board_items (board_id, asset_id, kind, shape_id) values (${b!.id}, ${saved}, 'image', 'shape:s')`;
    await expect(shareBoard(alice, b!.id, {})).rejects.toThrow(/stay inside the workspace/);
    await expect(exportBoardZip(alice, b!.id)).rejects.toThrow(/stay inside the workspace/);
  });
  it("ZIP holds the shareable originals and a credits file; PNG draws a blank tile for the rest", async () => {
    const zip = await exportBoardZip(alice, board);
    expect(zip.included).toBe(6);
    expect(zip.left_out).toBe(1);
    const z = await JSZip.loadAsync(zip.buffer);
    expect(Object.keys(z.files).sort()).toEqual(["001.jpg", "002.jpg", "003.jpg", "004.jpg", "005.jpg", "006.jpg", "CREDITS.txt"]);
    const credits = await z.file("CREDITS.txt")!.async("string");
    expect(credits).toMatch(/6 images included; 1 left out/);
    expect(credits).not.toMatch(/example\.com/);
    const png = await exportBoardPng(alice, board);
    expect(png.placeholders).toBe(1);
    const meta = await sharp(png.buffer).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBeGreaterThan(900);
    const f = exportFrame([{ x: 0, y: 0, w: 8000, h: 2000 }]);
    expect(f.width).toBeLessThanOrEqual(3200);
    expect(f.scale).toBeLessThan(1);
  });
});

describe("ideas, basic (no-AI) path", () => {
  it("describe saves a labelled description shown in the boards list", async () => {
    const r = await describeBoard(alice, board);
    expect(r.source).toBe("local");
    expect(r.description).toMatch(/7 references/);
    const listed = (await listBoards(alice, ws)).find((b) => b.id === board)!;
    expect(listed.description).toBe(r.description);
    expect(listed.description_source).toBe("local");
    expect(clip("One short sentence. Two is a much longer sentence that will not fit.", 30)).toBe("One short sentence.");
    expect(clip("Short.", 30)).toBe("Short.");
  });
  it("organise returns every image exactly once", async () => {
    const r = await organiseBoard(alice, board);
    expect(r.enough).toBe(true);
    expect(r.source).toBe("local");
    expect(r.groups.flatMap((g) => g.ids).sort()).toEqual([...owned, saved, twin].sort());
    expect(sanitizeGroups([{ name: "A", asset_ids: ["x", "ghost", "x"] }, { name: "", asset_ids: ["y"] }], ["x", "y", "z"]))
      .toEqual([{ name: "A", ids: ["x"] }, { name: "Group 2", ids: ["y"] }, { name: "Everything else", ids: ["z"] }]);
  });
  it("duplicates: the resized copy is caught by its perceptual hash", async () => {
    expect(hamming(await dhash(await picture(1)), await dhash(await sharp(await picture(1)).resize(180, 180).jpeg({ quality: 70 }).toBuffer()))).toBeLessThanOrEqual(6);
    const r = await boardDuplicates(alice, board);
    expect(r.sample).toBe(7);
    expect(r.near.some((g) => g.ids.includes(owned[0]!) && g.ids.includes(twin))).toBe(true);
    expect((await sql()<{ n: number }[]>`select count(phash)::int as n from assets where id = any(${[...owned, twin]}::uuid[])`)[0]!.n).toBe(6);
  });
  it("gaps, brief and identity answer with their source and sample size", async () => {
    const gaps = await boardGaps(alice, board);
    expect(gaps.source).toBe("local");
    expect(gaps.sample).toBe(7);
    expect(gaps.gaps.length).toBeGreaterThanOrEqual(3);
    const brief = await boardBrief(alice, board);
    expect(brief.source).toBe("local");
    expect(brief.brief!.objective).toMatch(/^Not stated/);
    const idn = await boardIdentity(alice, board);
    expect(idn.identity!.palette.length).toBeGreaterThanOrEqual(2);
    const stored = (await getBoard(alice, board)).board;
    expect((stored.brief as { source: string }).source).toBe("local");
    expect((stored.identity as { sample: number }).sample).toBe(7);
  });
  it("says when there is not enough to go on", async () => {
    const [b] = await sql()<{ id: string }[]>`insert into boards (workspace_id, name, created_by) values (${ws}, 'Thin', ${alice}) returning id`;
    await sql()`insert into board_items (board_id, asset_id, kind, shape_id) values (${b!.id}, ${owned[0]!}, 'image', 'shape:t')`;
    expect((await organiseBoard(alice, b!.id)).enough).toBe(false);
    expect((await boardGaps(alice, b!.id)).enough).toBe(false);
    expect((await boardBrief(alice, b!.id)).brief).toBeNull();
    expect((await boardRecommendations(alice, b!.id)).enough).toBe(false);
    expect((await boardContrast(alice, b!.id)).axes).toEqual([]);
  });
});

describe("search and recommendations", () => {
  it("search by description explains each match and stays inside the workspace", async () => {
    const r = await searchByDescription(alice, ws, "warm portraits");
    expect(r.source).toBe("local");
    expect(r.items.length).toBeGreaterThanOrEqual(3);
    expect(r.items[0]!.why.join(" ")).toMatch(/tagged portrait/);
    expect(r.items.every((i) => i.workspace_id === ws)).toBe(true);
    expect((await searchByDescription(alice, ws, "zeppelin")).items).toEqual([]);
    const outsider = await makeUser("eve");
    expect((await searchByDescription(outsider, ws, "warm portraits")).items).toEqual([]);
  });
  it("search by picture finds the same picture and does not save the query image", async () => {
    const before = (await sql()<{ n: number }[]>`select count(*)::int as n from assets where workspace_id = ${ws}`)[0]!.n;
    const r = await searchByImage(alice, ws, await picture(4));
    expect(r.items[0]!.id).toBe(owned[3]);
    expect(r.items[0]!.why[0]).toMatch(/% visual match/);
    expect((await sql()<{ n: number }[]>`select count(*)::int as n from assets where workspace_id = ${ws}`)[0]!.n).toBe(before);
    await expect(searchByImage(alice, ws, Buffer.from("not an image"))).rejects.toThrow(/not an image/);
  });
  it("for this board: suggests library images that are not on it, and forgets dismissed ones", async () => {
    const extra = (await ingestImage({ workspaceId: ws, userId: alice, buffer: await picture(21), origin: "upload", license: "owned" })).id;
    await waitForIdle();
    const r = await boardRecommendations(alice, board);
    expect(r.enough).toBe(true);
    expect(r.library.map((a) => a.id)).toContain(extra);
    expect(r.library.some((a) => [...owned, saved, twin].includes(a.id))).toBe(false);
    expect(r.stock.results).toEqual([]);
    await dismissRecommendation(bob, board, { asset_id: extra });
    const after = await boardRecommendations(alice, board);
    expect(after.library.map((a) => a.id)).not.toContain(extra);
    expect(after.dismissed).toBe(1);
    await expect(dismissRecommendation(vic, board, { asset_id: owned[0]! })).rejects.toThrow();
  });
});
