/**
 * Share links against the test database: what may be shared, tokens, expiry, revocation, the
 * passcode, what the public page exposes, client comments and decisions, and the taste signals
 * client decisions become. Runs with the local LLM, so it costs nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "sharp";
import { asUser, serviceDb } from "@/lib/db";
import { storage } from "@/lib/storage";
import { hashToken } from "@/lib/crypto";
import { createLink, getLink, linkStatus, listLinks, loadPublicImage, publicAssetId, resolvePublicLink, revealLinkUrl, updateLink, checkPasscode, type CreateLinkInput } from "@/lib/reviews/links";
import { addClientComment, addClientDecision, addTeamComment, addTeamDecision, decisionHistory, historyQuerySchema, listNotifications, markNotificationsRead, setCommentResolved } from "@/lib/reviews/feedback";
import { publicView } from "@/lib/reviews/public";
import { hashPasscode, linkTokenHash, passCookieValid, passCookieValue, passcodeMatches } from "@/lib/reviews/tokens";
import { updatePolicies } from "@/lib/agency/policies";
import { createBrief, createPresentation } from "@/lib/agency/documents";
import { createTrack } from "@/lib/taste/tracks";

process.env.LLM_PROVIDER = "local";

const sql = () => serviceDb();
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e4)}`;
const users: string[] = [];
const workspaces: string[] = [];

async function makeUser(tag: string) {
  const email = `reviews-${tag}-${stamp}@test.local`;
  const [u] = await sql()<{ id: string }[]>`insert into auth.users (email) values (${email}) returning id`;
  const [w] = await sql()<{ id: string; slug: string; name: string }[]>`select id, slug, name from workspaces where owner_id = ${u!.id}`;
  users.push(u!.id);
  workspaces.push(w!.id);
  return { id: u!.id, email, wsId: w!.id, slug: w!.slug, wsName: w!.name };
}

let n = 0;
type Kind = "owned" | "generated" | "saved" | "unsplash";
async function addAsset(wsId: string, userId: string, kind: Kind = "owned", generationId: string | null = null): Promise<string> {
  const i = n++;
  const path = `rv/${stamp}/${i}.png`;
  if (kind !== "unsplash") {
    const buf = await sharp({ create: { width: 64, height: 80, channels: 3, background: { r: 40 + i * 9, g: 90, b: 120 } } }).png().toBuffer();
    await storage().put("assets", path, buf, "image/png");
    await storage().put("assets", `${path}.thumb.webp`, await sharp(buf).webp().toBuffer(), "image/webp");
  }
  const [a] = await sql()<{ id: string }[]>`
    insert into assets (workspace_id, created_by, origin, storage_path, thumb_path, hotlink_url, license, mime, width, height, generation_id, is_brand_owned)
    values (${wsId}, ${userId}, ${kind === "saved" ? "extension" : kind === "unsplash" ? "stock_unsplash" : kind === "generated" ? "generated" : "upload"},
      ${kind === "unsplash" ? null : path}, ${kind === "unsplash" ? null : `${path}.thumb.webp`}, ${kind === "unsplash" ? "https://images.unsplash.com/photo-x" : null},
      ${kind === "saved" ? "third_party_saved" : kind === "unsplash" ? "unsplash" : kind}, 'image/png', 64, 80, ${generationId}, ${kind === "owned"})
    returning id`;
  return a!.id;
}

const tokenOf = (url: string) => url.split("/review/")[1]!;
const input = (wsId: string, assetIds: string[], extra: Partial<CreateLinkInput> = {}): CreateLinkInput => ({
  workspace_id: wsId, title: "Spring launch", asset_ids: assetIds, allow_comments: true, allow_decisions: true, allow_download: false, ...extra,
});

let alice: Awaited<ReturnType<typeof makeUser>>;
let bob: Awaited<ReturnType<typeof makeUser>>;
let viewer: Awaited<ReturnType<typeof makeUser>>;
let owned: string[];
let saved: string;
let stock: string;
let campaignId: string;

beforeAll(async () => {
  alice = await makeUser("alice");
  bob = await makeUser("bob");
  viewer = await makeUser("viewer");
  await sql()`insert into workspace_members (workspace_id, user_id, role, title) values (${alice.wsId}, ${viewer.id}, 'viewer', 'reviewer')`;
  await sql()`update brand_kits set brand_name = 'Halden' where workspace_id = ${alice.wsId}`;
  owned = [await addAsset(alice.wsId, alice.id), await addAsset(alice.wsId, alice.id, "generated"), await addAsset(alice.wsId, alice.id)];
  saved = await addAsset(alice.wsId, alice.id, "saved");
  stock = await addAsset(alice.wsId, alice.id, "unsplash");
  const [b] = await sql()<{ id: string }[]>`insert into boards (workspace_id, name, created_by) values (${alice.wsId}, 'Mood', ${alice.id}) returning id`;
  const [c] = await sql()<{ id: string }[]>`
    insert into campaigns (workspace_id, name, source_board_id, brief, channels, created_by) values (${alice.wsId}, 'Secret campaign name', ${b!.id}, 'Sell the spring range to walkers.', '{instagram}', ${alice.id}) returning id`;
  campaignId = c!.id;
});

afterAll(async () => {
  await sql()`delete from workspaces where id = any(${workspaces}::uuid[])`;
  await sql()`delete from auth.users where id = any(${users}::uuid[])`;
});

describe("what may be shared (F10, constraint 4)", () => {
  it("refuses the whole link when a saved third-party image is in the selection, and says why", async () => {
    const before = (await listLinks(alice.id, alice.wsId)).length;
    await expect(createLink(alice.id, input(alice.wsId, [owned[0]!, saved]))).rejects.toMatchObject({ status: 422, code: "not_shareable" });
    await expect(createLink(alice.id, input(alice.wsId, [owned[0]!, saved]))).rejects.toThrow(/1 image can't be shared outside the workspace: 1 saved from the web/);
    expect((await listLinks(alice.id, alice.wsId)).length).toBe(before);
  });

  it("refuses hotlinked stock, and images from another workspace", async () => {
    await expect(createLink(alice.id, input(alice.wsId, [stock]))).rejects.toThrow(/hotlinked stock/);
    const bobAsset = await addAsset(bob.wsId, bob.id);
    await expect(createLink(alice.id, input(alice.wsId, [owned[0]!, bobAsset]))).rejects.toThrow(/not in this workspace/);
  });

  it("someone outside the workspace cannot create a link in it (Row Level Security)", async () => {
    await expect(createLink(bob.id, input(alice.wsId, [owned[0]!]))).rejects.toThrow(/row-level security/);
    await expect(createLink(viewer.id, input(alice.wsId, [owned[0]!]))).rejects.toThrow(/row-level security/);
  });
});

describe("tokens, expiry and revocation (F10)", () => {
  let url: string;
  let linkId: string;

  it("creates a link that expires in 14 days, with a long random token that is stored only hashed and sealed", async () => {
    const l = await createLink(alice.id, input(alice.wsId, owned, { campaign_id: campaignId }));
    url = l.url;
    linkId = l.id;
    const token = tokenOf(url);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const days = (new Date(l.expires_at).getTime() - Date.now()) / 86400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThan(14.1);
    const [row] = await sql()<{ token_hash: string; token_sealed: string }[]>`select token_hash, token_sealed from review_links where id = ${linkId}`;
    expect(row!.token_hash).toBe(hashToken(token));
    expect(row!.token_hash).not.toContain(token);
    expect(row!.token_sealed).not.toContain(token);
    const [dump] = await sql()<{ j: string }[]>`select to_jsonb(l)::text as j from review_links l where id = ${linkId}`;
    expect(dump!.j).not.toContain(token);
    expect(await revealLinkUrl(alice.wsId, linkId)).toBe(url);
    await expect(revealLinkUrl(bob.wsId, linkId)).rejects.toThrow(/not found/i);
  });

  it("two links never share a token", async () => {
    const a = await createLink(alice.id, input(alice.wsId, [owned[0]!]));
    const b = await createLink(alice.id, input(alice.wsId, [owned[0]!]));
    expect(tokenOf(a.url)).not.toBe(tokenOf(b.url));
  });

  it("resolves only the exact token: a guess, a truncation, a changed character or another shape all fail the same way", async () => {
    const token = tokenOf(url);
    expect((await resolvePublicLink(token))?.id).toBe(linkId);
    const flipped = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    for (const bad of [flipped, token.slice(0, 20), `${token}x`, "", "../../etc/passwd", linkId, "a".repeat(43), `${token.slice(0, 42)}%`]) {
      expect(await resolvePublicLink(bad), bad).toBeNull();
    }
    expect(linkTokenHash("short")).toBeNull();
    expect(linkTokenHash("has spaces and / slashes that are long enough to pass a length check")).toBeNull();
  });

  it("the members' view never includes the token, its hash, the sealed copy or the passcode hash", async () => {
    const link = await getLink(alice.id, linkId);
    expect(Object.keys(link!)).not.toEqual(expect.arrayContaining(["token_hash"]));
    expect(JSON.stringify(link)).not.toContain(tokenOf(url));
    await expect(asUser(alice.id, (tx) => tx`select token_sealed from review_links where id = ${linkId}`)).rejects.toThrow(/permission denied/);
    await expect(asUser(alice.id, (tx) => tx`select passcode_hash from review_links where id = ${linkId}`)).rejects.toThrow(/permission denied/);
    await expect(asUser(alice.id, (tx) => tx`select token_hash from review_links where id = ${linkId}`)).rejects.toThrow(/permission denied/);
  });

  it("stops resolving the moment it expires", async () => {
    const l = await createLink(alice.id, input(alice.wsId, [owned[0]!]));
    expect(await resolvePublicLink(tokenOf(l.url))).not.toBeNull();
    await sql()`update review_links set expires_at = now() - interval '1 second' where id = ${l.id}`;
    expect(await resolvePublicLink(tokenOf(l.url))).toBeNull();
    expect((await getLink(alice.id, l.id))!.status).toBe("expired");
    await expect(revealLinkUrl(alice.wsId, l.id)).resolves.toContain("/review/");
  });

  it("clamps the expiry to the workspace maximum, at creation and when extended", async () => {
    await updatePolicies(alice.wsId, alice.id, { link_expiry_max_days: 5 });
    const l = await createLink(alice.id, input(alice.wsId, [owned[0]!], { expires_in_days: 90 }));
    expect((new Date(l.expires_at).getTime() - Date.now()) / 86400_000).toBeLessThan(5.1);
    await updateLink(alice.id, alice.wsId, l.id, { expires_in_days: 60 });
    const again = await getLink(alice.id, l.id);
    expect((again!.expires_at.getTime() - Date.now()) / 86400_000).toBeLessThan(5.1);
    await updatePolicies(alice.wsId, alice.id, { link_expiry_max_days: 30 });
  });

  it("can be revoked by an editor, for good, and not by a viewer or an outsider", async () => {
    const l = await createLink(alice.id, input(alice.wsId, [owned[0]!]));
    const token = tokenOf(l.url);
    await expect(updateLink(bob.id, alice.wsId, l.id, { revoke: true })).rejects.toThrow(/not found/i);
    await updateLink(viewer.id, alice.wsId, l.id, { revoke: true });
    expect(await resolvePublicLink(token), "a viewer's revoke changes nothing").not.toBeNull();
    await updateLink(alice.id, alice.wsId, l.id, { revoke: true });
    expect(await resolvePublicLink(token)).toBeNull();
    expect(linkStatus((await getLink(alice.id, l.id))!)).toBe("revoked");
    await expect(updateLink(alice.id, alice.wsId, l.id, { expires_in_days: 7 })).rejects.toThrow(/can't be extended/);
    expect(await resolvePublicLink(token)).toBeNull();
    const img = await loadPublicImage({ ...(await getLink(alice.id, l.id))!, passcode_hash: null }, 0, "current", "thumb");
    expect(img, "the library still has the image; only resolvePublicLink gates the public routes").not.toBeNull();
  });
});

describe("passcode", () => {
  it("stores a salted hash and matches only the right passcode", () => {
    const a = hashPasscode("walnut-42");
    const b = hashPasscode("walnut-42");
    expect(a).not.toBe(b);
    expect(a).not.toContain("walnut");
    expect(passcodeMatches("walnut-42", a)).toBe(true);
    expect(passcodeMatches("walnut-43", a)).toBe(false);
    expect(passcodeMatches("", a)).toBe(false);
    expect(passcodeMatches("walnut-42", "garbage")).toBe(false);
  });

  it("binds the unlock cookie to the link and to the current passcode", () => {
    const h1 = hashPasscode("one-two");
    const v = passCookieValue("link-a", h1);
    expect(passCookieValid(v, "link-a", h1)).toBe(true);
    expect(passCookieValid(v, "link-b", h1)).toBe(false);
    expect(passCookieValid(v, "link-a", hashPasscode("one-two"))).toBe(false);
    expect(passCookieValid(undefined, "link-a", h1)).toBe(false);
    expect(passCookieValid("", "link-a", h1)).toBe(false);
  });

  it("checks the passcode on the link, and policy can require one on every link", async () => {
    const l = await createLink(alice.id, input(alice.wsId, [owned[0]!], { passcode: "walnut-42" }));
    const link = (await resolvePublicLink(tokenOf(l.url)))!;
    expect(link.passcode_hash).toBeTruthy();
    expect(checkPasscode(link, "walnut-42")).toBe(true);
    expect(checkPasscode(link, "wrong")).toBe(false);
    expect((await getLink(alice.id, l.id))!.has_passcode).toBe(true);

    await updatePolicies(alice.wsId, alice.id, { passcode_required: true });
    await expect(createLink(alice.id, input(alice.wsId, [owned[0]!]))).rejects.toThrow(/requires a passcode/);
    await expect(updateLink(alice.id, alice.wsId, l.id, { passcode: null })).rejects.toThrow(/requires a passcode/);
    await updatePolicies(alice.wsId, alice.id, { passcode_required: false });
    await updateLink(alice.id, alice.wsId, l.id, { passcode: null });
    expect((await resolvePublicLink(tokenOf(l.url)))!.passcode_hash).toBeNull();
  });
});

describe("what the public page exposes", () => {
  it("shows the chosen images by position, the agency name and the title, and nothing else about the workspace", async () => {
    const l = await createLink(alice.id, input(alice.wsId, owned, { campaign_id: campaignId, message: "First round" }));
    const link = (await resolvePublicLink(tokenOf(l.url)))!;
    const view = await publicView(link);
    expect(view.agency_name).toBe(alice.wsName);
    expect(view.title).toBe("Spring launch");
    expect(view.images.map((i) => i.key)).toEqual([0, 1, 2]);
    expect(view.images.every((i) => i.available)).toBe(true);
    const json = JSON.stringify(view);
    for (const secret of [alice.wsId, alice.slug, alice.id, alice.email, campaignId, "Secret campaign name", link.id, ...owned, saved, stock, "rv/", "storage", tokenOf(l.url), "Halden"]) {
      expect(json, secret).not.toContain(secret);
    }
    expect(Object.keys(view).sort()).toEqual(["agency_name", "comments", "document", "expires_at", "has_logo", "images", "kind", "message", "permissions", "round", "title"]);
    expect(Object.keys(view.images[0]!).sort()).toEqual(["available", "decision", "has_previous", "height", "key", "width"]);
  });

  it("serves only images named by the link, and stops serving one that becomes private or is removed", async () => {
    const l = await createLink(alice.id, input(alice.wsId, [owned[0]!, owned[2]!]));
    const link = (await resolvePublicLink(tokenOf(l.url)))!;
    expect((await loadPublicImage(link, 0, "current", "full"))!.mime).toBe("image/png");
    expect((await loadPublicImage(link, 1, "current", "thumb"))!.mime).toBe("image/webp");
    for (const key of [2, 3, -1, 1.5, Number.NaN, 1e9]) expect(await loadPublicImage(link, key, "current", "full"), String(key)).toBeNull();
    expect(await loadPublicImage(link, 0, "previous", "full")).toBeNull();
    expect(await loadPublicImage(link, 0, "logo", "full")).toBeNull();
    expect(publicAssetId(link, 0, "current")).toBe(owned[0]);

    // The brand un-marks the image as theirs after the link was made: it is a saved web image again.
    await sql()`update assets set license = 'third_party_saved', is_brand_owned = false where id = ${owned[2]!}`;
    expect(await loadPublicImage(link, 1, "current", "full")).toBeNull();
    expect(await loadPublicImage(link, 1, "current", "thumb")).toBeNull();
    expect((await publicView(link)).images.map((i) => i.available)).toEqual([true, false]);
    await sql()`update assets set license = 'owned', is_brand_owned = true, status = 'removed' where id = ${owned[2]!}`;
    expect(await loadPublicImage(link, 1, "current", "full")).toBeNull();
    await sql()`update assets set status = 'active' where id = ${owned[2]!}`;
    expect(await loadPublicImage(link, 1, "current", "full")).not.toBeNull();
  });

  it("names a client workspace's agency, not the client workspace", async () => {
    const [client] = await sql()<{ id: string }[]>`
      insert into workspaces (slug, name, owner_id, agency_workspace_id, client_name) values (${`client-${stamp}`}, 'Confidential Client Ltd', ${alice.id}, ${alice.wsId}, 'Confidential Client Ltd') returning id`;
    workspaces.push(client!.id);
    await sql()`insert into workspace_members (workspace_id, user_id, role) values (${client!.id}, ${alice.id}, 'owner')`;
    await sql()`insert into brand_kits (workspace_id) values (${client!.id})`;
    const asset = await addAsset(client!.id, alice.id);
    const l = await createLink(alice.id, input(client!.id, [asset], { title: "Round one" }));
    const view = await publicView((await resolvePublicLink(tokenOf(l.url)))!);
    expect(view.agency_name).toBe(alice.wsName);
    expect(JSON.stringify(view)).not.toContain("Confidential Client");
  });
});

describe("client comments and decisions (F11, F7)", () => {
  let link: NonNullable<Awaited<ReturnType<typeof resolvePublicLink>>>;
  let linkId: string;

  beforeAll(async () => {
    const l = await createLink(alice.id, input(alice.wsId, owned, { campaign_id: campaignId }));
    linkId = l.id;
    link = (await resolvePublicLink(tokenOf(l.url)))!;
    await sql()`delete from rate_limits where key like 'once:notify:%'`;
  });

  it("a client comments with a pin, the team is notified in the app and by one email", async () => {
    const outboxBefore = (await sql()<{ n: number }[]>`select count(*)::int as n from email_outbox where to_email = ${alice.email} and kind = 'notify_review_comment'`)[0]!.n;
    const c = await addClientComment(link, { image: 0, name: "Dana (client)", body: "Can the bottle sit lower?", pin: { x: 0.4, y: 0.7 } });
    expect(c.author_kind).toBe("client");
    expect(c.author_user_id).toBeNull();
    expect(c.pin).toEqual({ x: 0.4, y: 0.7 });
    await addClientComment(link, { image: 1, name: "Dana (client)", body: "Love this one." });
    const notes = await listNotifications(alice.id, alice.wsId);
    expect(notes.filter((x) => x.kind === "review_comment")).toHaveLength(2);
    expect(notes[0]!.read).toBe(false);
    expect(notes[0]!.href).toBe(`/w/${alice.slug}/approvals/${linkId}`);
    const outboxAfter = (await sql()<{ n: number }[]>`select count(*)::int as n from email_outbox where to_email = ${alice.email} and kind = 'notify_review_comment'`)[0]!.n;
    expect(outboxAfter - outboxBefore, "two comments within ten minutes send one email").toBe(1);
    const toViewer = await sql()`select 1 from email_outbox where to_email = ${viewer.email} and kind like 'notify_%'`;
    expect(toViewer, "viewers are not emailed").toHaveLength(0);
    await markNotificationsRead(alice.id, alice.wsId);
    expect((await listNotifications(alice.id, alice.wsId)).every((x) => x.read)).toBe(true);
    expect((await listNotifications(viewer.id, alice.wsId)).some((x) => !x.read), "read state is per person").toBe(true);
    await expect(listNotifications(bob.id, alice.wsId)).resolves.toEqual([]);
  });

  it("validates what a client sends", async () => {
    await expect(addClientComment(link, { image: 99, name: "Dana", body: "x" })).rejects.toThrow(/not part of this review/);
    await expect(addClientComment(link, { image: 0, name: "", body: "x" })).rejects.toThrow();
    await expect(addClientComment(link, { image: 0, name: "Dana", body: "" })).rejects.toThrow();
    await expect(addClientComment(link, { image: 0, name: "Dana", body: "x", pin: { x: 2, y: 0 } })).rejects.toThrow();
    await expect(addClientComment(link, { image: 0, name: "Dana", body: "x".repeat(2001) })).rejects.toThrow();
    await expect(addClientDecision(link, { image: 0, name: "Dana", decision: "changes_requested" })).rejects.toThrow(/Say what should change/);
    await expect(addClientDecision(link, { image: 0, name: "Dana", decision: "rejected", reason: "no" })).rejects.toThrow();
    // A reply must belong to a thread on the same image of the same link.
    const other = await createLink(alice.id, input(alice.wsId, [owned[0]!]));
    const foreign = await addClientComment((await resolvePublicLink(tokenOf(other.url)))!, { image: 0, name: "Eve", body: "elsewhere" });
    await expect(addClientComment(link, { image: 0, name: "Dana", body: "reply", parent_id: foreign.id })).rejects.toThrow(/not part of this review/);
  });

  it("respects the link's permissions", async () => {
    const l = await createLink(alice.id, input(alice.wsId, [owned[0]!], { allow_comments: false, allow_decisions: false }));
    const locked = (await resolvePublicLink(tokenOf(l.url)))!;
    await expect(addClientComment(locked, { image: 0, name: "Dana", body: "hello" })).rejects.toMatchObject({ status: 403 });
    await expect(addClientDecision(locked, { image: 0, name: "Dana", decision: "approved" })).rejects.toMatchObject({ status: 403 });
    expect((await publicView(locked)).permissions).toEqual({ comment: false, decide: false, download: false });
  });

  it("a client decision is recorded, becomes one taste signal on the brand profile, and a changed mind replaces it", async () => {
    const d = await addClientDecision(link, { image: 0, name: "Dana (client)", decision: "changes_requested", reason: "Too dark around the label" });
    expect(d).toMatchObject({ decision: "changes_requested", actor_kind: "client", actor_user_id: null, actor_name: "Dana (client)", campaign_id: campaignId, link_id: linkId });
    const signals = () => sql()<{ kind: string; note: string | null; source: string; user_id: string | null; track_kind: string }[]>`
      select s.kind, s.note, s.source, s.user_id, t.kind as track_kind from taste_signals s join taste_tracks t on t.id = s.track_id
      where s.asset_id = ${owned[0]!} and s.source = 'review'`;
    expect(await signals()).toEqual([{ kind: "reject", note: "Too dark around the label", source: "review", user_id: null, track_kind: "brand" }]);
    await addClientDecision(link, { image: 0, name: "Dana (client)", decision: "approved" });
    expect(await signals()).toEqual([{ kind: "approve", note: null, source: "review", user_id: null, track_kind: "brand" }]);
    const view = await publicView(link);
    expect(view.images[0]!.decision).toMatchObject({ decision: "approved", by: "Dana (client)" });
    const rows = await sql()`select 1 from creative_decisions where link_id = ${linkId} and asset_id = ${owned[0]!}`;
    expect(rows, "history keeps both decisions").toHaveLength(2);
  });

  it("uses the workspace's client profile for client signals once one exists, and signals stay in the workspace", async () => {
    const track = await createTrack({ workspaceId: alice.wsId, userId: alice.id, kind: "client", name: "Client taste" });
    await addClientDecision(link, { image: 1, name: "Dana (client)", decision: "approved" });
    const rows = await sql()<{ track_id: string; workspace_id: string }[]>`select track_id, workspace_id from taste_signals where asset_id = ${owned[1]!} and source = 'review'`;
    expect(rows).toEqual([{ track_id: track.id, workspace_id: alice.wsId }]);
    const elsewhere = await sql()`select 1 from taste_signals where source = 'review' and workspace_id = ${bob.wsId}`;
    expect(elsewhere).toHaveLength(0);
  });

  it("team members comment and decide as themselves; a reviewer can comment but not resolve; an outsider can do neither", async () => {
    const thread = (await publicView(link)).comments.find((c) => c.pin)!;
    const reply = await addTeamComment(alice.id, { workspace_id: alice.wsId, link_id: linkId, asset_id: owned[0]!, body: "We will lower it.", parent_id: thread.id });
    expect(reply).toMatchObject({ author_kind: "team", author_user_id: alice.id, parent_id: thread.id });
    const fromReviewer = await addTeamComment(viewer.id, { workspace_id: alice.wsId, link_id: linkId, asset_id: owned[0]!, body: "Agree with the client." });
    expect(fromReviewer.author_user_id).toBe(viewer.id);
    await expect(setCommentResolved(viewer.id, alice.wsId, thread.id, true)).rejects.toThrow(/can't resolve/);
    await setCommentResolved(alice.id, alice.wsId, thread.id, true);
    expect((await publicView(link)).comments.find((c) => c.id === thread.id)!.resolved).toBe(true);
    await expect(addTeamComment(bob.id, { workspace_id: alice.wsId, link_id: linkId, asset_id: owned[0]!, body: "intruder" })).rejects.toThrow(/row-level security|not part of this review/);
    await expect(addTeamComment(alice.id, { workspace_id: alice.wsId, link_id: linkId, asset_id: saved, body: "not on the link" })).rejects.toThrow(/not part of this review/);

    const d = await addTeamDecision(alice.id, { workspace_id: alice.wsId, link_id: linkId, asset_id: owned[2]!, decision: "rejected", reason: "Off palette" });
    expect(d).toMatchObject({ actor_kind: "team", actor_user_id: alice.id, campaign_id: campaignId });
    await expect(addTeamDecision(alice.id, { workspace_id: alice.wsId, asset_id: owned[2]!, decision: "rejected" })).rejects.toThrow(/Say why/);
    await expect(addTeamDecision(bob.id, { workspace_id: alice.wsId, asset_id: owned[2]!, decision: "approved" })).rejects.toThrow(/row-level security/);
    // Nobody can pose as the client, or as someone else, through Row Level Security.
    await expect(asUser(alice.id, (tx) => tx`insert into creative_decisions (workspace_id, asset_id, link_id, decision, actor_kind, actor_name) values (${alice.wsId}, ${owned[0]!}, ${linkId}, 'approved', 'client', 'Dana')`)).rejects.toThrow(/row-level security/);
    await expect(asUser(viewer.id, (tx) => tx`insert into review_comments (workspace_id, asset_id, author_kind, author_user_id, author_name, body) values (${alice.wsId}, ${owned[0]!}, 'team', ${alice.id}, 'Alice', 'forged')`)).rejects.toThrow(/row-level security/);
    // History is append-only.
    await expect(asUser(alice.id, (tx) => tx`delete from creative_decisions where id = ${d.id}`)).rejects.toThrow(/permission denied/);
    await expect(asUser(alice.id, (tx) => tx`update creative_decisions set decision = 'approved' where id = ${d.id}`)).rejects.toThrow(/permission denied/);
    const [still] = await sql()<{ decision: string }[]>`select decision from creative_decisions where id = ${d.id}`;
    expect(still!.decision).toBe("rejected");
  });

  it("lists every decision with who, when, client or team and the reason, and filters them", async () => {
    await sql()`insert into taste_feedback (workspace_id, asset_id, user_id, rating, reason) values (${alice.wsId}, ${owned[1]!}, ${alice.id}, 'rejected', 'Stray text')`;
    const q = (o: Record<string, string> = {}) => decisionHistory(alice.id, historyQuerySchema.parse({ workspace_id: alice.wsId, ...o }));
    const all = await q();
    expect(all.entries.length).toBe(5);
    expect(all.totals).toEqual({ approved: 2, changes_requested: 1, rejected: 2 });
    expect(all.entries.every((e) => e.created_at instanceof Date && e.actor_name.length > 0)).toBe(true);
    const client = await q({ who: "client" });
    expect(client.entries.map((e) => e.actor_kind)).toEqual(["client", "client", "client"]);
    expect(client.entries.every((e) => e.link_title === "Spring launch" && e.campaign_name === "Secret campaign name")).toBe(true);
    const rejected = await q({ decision: "rejected" });
    expect(rejected.entries.map((e) => e.via).sort()).toEqual(["rating", "review"]);
    expect(rejected.entries.find((e) => e.via === "rating")).toMatchObject({ reason: "Stray text", actor_kind: "team" });
    expect((await q({ who: "team", decision: "approved" })).entries).toEqual([]);
    expect((await q({ from: "2999-01-01" })).entries).toEqual([]);
    expect((await q({ campaign_id: campaignId })).entries.length).toBe(4);
    await expect(decisionHistory(bob.id, historyQuerySchema.parse({ workspace_id: alice.wsId }))).resolves.toMatchObject({ entries: [], totals: {} });
  });
});

describe("rounds: comparing with the previous version", () => {
  it("pairs an edit with the image it came from, then by position, and serves the previous image only through the new link", async () => {
    const first = await createLink(alice.id, input(alice.wsId, [owned[0]!, owned[2]!], { title: "Round 1" }));
    const [g] = await sql()<{ id: string }[]>`
      insert into generations (workspace_id, user_id, kind, source_asset_id, status) values (${alice.wsId}, ${alice.id}, 'edit', ${owned[2]!}, 'done') returning id`;
    const edited = await addAsset(alice.wsId, alice.id, "generated", g!.id);
    const fresh = await addAsset(alice.wsId, alice.id, "generated");
    const second = await createLink(alice.id, input(alice.wsId, [fresh, edited], { title: "Round 2", parent_link_id: first.id }));
    expect(second.round).toBe(2);
    const link = (await resolvePublicLink(tokenOf(second.url)))!;
    expect(link.replaces).toEqual({ [edited]: owned[2]!, [fresh]: owned[0]! });
    const view = await publicView(link);
    expect(view.round).toBe(2);
    expect(view.images.map((i) => i.has_previous)).toEqual([true, true]);
    expect(await loadPublicImage(link, 1, "previous", "full")).not.toBeNull();
    expect(publicAssetId(link, 1, "previous")).toBe(owned[2]);
    // A previous image that has since become private is not shown.
    await sql()`update assets set license = 'third_party_saved' where id = ${owned[2]!}`;
    expect(await loadPublicImage(link, 1, "previous", "full")).toBeNull();
    expect((await publicView(link)).images[1]!.has_previous).toBe(false);
    await sql()`update assets set license = 'owned' where id = ${owned[2]!}`;
    await expect(createLink(alice.id, input(alice.wsId, [fresh], { parent_link_id: (await createLink(bob.id, input(bob.wsId, [await addAsset(bob.wsId, bob.id)]))).id }))).rejects.toThrow(/earlier review link was not found/);
  });
});

describe("briefs and presentations (F22, F23)", () => {
  it("a brief carries the brand's rules and only references the workspace may share", async () => {
    await sql()`update assets set is_past_work = true where id = any(${[owned[0]!, saved]}::uuid[])`;
    await sql()`update brand_kits set colors = ${sql().json([{ hex: "#c8a45c", name: "Brass", role: "primary" }] as never)}, fonts = ${sql().json([{ family: "Canela", role: "heading" }] as never)}, do_list = '{"Show hands"}', dont_list = '{"Neon"}' where workspace_id = ${alice.wsId}`;
    await sql()`insert into brand_rules (workspace_id, category, level, text, value, confirmed_at) values (${alice.wsId}, 'color', 'mandatory', 'Brass', '{"hex":"#c8a45c","tolerance":14}', now()), (${alice.wsId}, 'imagery', 'experimental', 'Not yet a rule', '{}', null)`;
    const l = await createBrief(alice.id, { workspace_id: alice.wsId, campaign_id: campaignId, notes: "Deliver layered files." });
    const link = (await resolvePublicLink(tokenOf(l.url)))!;
    expect(link.kind).toBe("brief");
    expect(link.asset_ids).toContain(owned[0]);
    expect(link.asset_ids).not.toContain(saved);
    expect(link.allow_comments || link.allow_decisions).toBe(false);
    const view = await publicView(link);
    const doc = view.document as Record<string, unknown>;
    expect(doc.doc).toBe("brief");
    expect(doc.overview_source).toBe("local");
    expect(doc.brand_name).toBe("Halden");
    expect(doc.palette).toEqual([{ hex: "#c8a45c", name: "Brass", role: "primary" }]);
    expect(doc.rules).toEqual([{ level: "mandatory", category: "color", text: "Brass", hex: "#c8a45c" }]);
    expect((doc.deliverables as { id: string }[]).map((d) => d.id)).toEqual(["ig_post", "ig_square", "story"]);
    expect(doc.notes).toBe("Deliver layered files.");
    expect(JSON.stringify(view)).not.toContain(alice.wsId);
    expect(JSON.stringify(view)).not.toContain("Not yet a rule");
    await expect(addClientComment(link, { image: 0, name: "Dana", body: "hi" })).rejects.toMatchObject({ status: 403 });
    await sql()`update assets set is_past_work = false where id = ${saved}`;
  });

  it("a presentation needs favourites, refuses private images, and carries the agency's name and accent", async () => {
    await expect(createPresentation(alice.id, { workspace_id: alice.wsId, campaign_id: campaignId })).rejects.toThrow(/Pick at least one favourite/);
    await expect(createPresentation(alice.id, { workspace_id: alice.wsId, campaign_id: campaignId, asset_ids: [owned[0]!, saved] })).rejects.toMatchObject({ status: 422 });
    await sql()`update workspaces set brand_accent = '#336699' where id = ${alice.wsId}`;
    const l = await createPresentation(alice.id, { workspace_id: alice.wsId, campaign_id: campaignId, asset_ids: [owned[0]!, owned[1]!], intro: "A walk in early light." });
    const view = await publicView((await resolvePublicLink(tokenOf(l.url)))!);
    expect(view.kind).toBe("presentation");
    const doc = view.document as Record<string, unknown>;
    expect(doc).toMatchObject({ doc: "presentation", agency_name: alice.wsName, accent: "#336699", title: "Secret campaign name", idea: "Sell the spring range to walkers.", intro: "A walk in early light." });
    expect((doc.next_steps as string[]).length).toBe(3);
    expect(JSON.stringify(view)).not.toMatch(/atelier/i);
    await expect(createPresentation(bob.id, { workspace_id: alice.wsId, campaign_id: campaignId, asset_ids: [owned[0]!] })).rejects.toThrow(/row-level security/);
  });
});
