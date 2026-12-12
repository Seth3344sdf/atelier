/** Which images may leave the workspace on a share link. Pure. */
import { describe, expect, it } from "vitest";
import { blockedMessage, isShareable, partitionShareable, shareBlock, type ShareCandidate } from "@/lib/reviews/eligibility";

const base: ShareCandidate = { id: "a", status: "active", license: "owned", storage_path: "ws/a.jpg", hotlink_url: null };

describe("share eligibility", () => {
  it("allows stored images the brand owns, generated, or holds under an open licence", () => {
    for (const license of ["owned", "generated", "cc0", "cc_by"]) expect(shareBlock({ ...base, license })).toBeNull();
  });

  it("never allows a saved third-party image, whatever else is true of it", () => {
    expect(shareBlock({ ...base, license: "third_party_saved" })).toBe("third_party_saved");
    expect(isShareable({ ...base, license: "third_party_saved", storage_path: "x", hotlink_url: null })).toBe(false);
  });

  it("never allows hotlinked stock: a hotlink url, an unsplash licence, or no stored copy", () => {
    expect(shareBlock({ ...base, license: "unsplash", storage_path: null, hotlink_url: "https://images.unsplash.com/x" })).toBe("hotlinked");
    expect(shareBlock({ ...base, license: "unsplash" })).toBe("hotlinked");
    expect(shareBlock({ ...base, hotlink_url: "https://example.com/x.jpg" })).toBe("hotlinked");
    expect(shareBlock({ ...base, storage_path: null })).toBe("hotlinked");
  });

  it("blocks removed images, unknown licences and images that are not there (an allowlist, not a blocklist)", () => {
    expect(shareBlock({ ...base, status: "removed" })).toBe("removed");
    expect(shareBlock({ ...base, license: "some_future_licence" })).toBe("licence");
    expect(shareBlock(undefined)).toBe("missing");
    expect(shareBlock(null)).toBe("missing");
  });

  it("partitions a request in the asked order, without duplicates, and reports ids from other workspaces as missing", () => {
    const rows: ShareCandidate[] = [
      { ...base, id: "own" },
      { ...base, id: "saved", license: "third_party_saved" },
      { ...base, id: "stock", license: "unsplash", storage_path: null, hotlink_url: "https://x" },
    ];
    const p = partitionShareable(["stock", "own", "elsewhere", "saved", "own"], rows);
    expect(p.ok).toEqual(["own"]);
    expect(p.blocked).toEqual([{ id: "stock", reason: "hotlinked" }, { id: "elsewhere", reason: "missing" }, { id: "saved", reason: "third_party_saved" }]);
  });

  it("explains what was blocked in one plain sentence", () => {
    expect(blockedMessage([])).toBe("");
    const one = blockedMessage([{ id: "a", reason: "third_party_saved" }]);
    expect(one).toMatch(/^1 image can't be shared outside the workspace: 1 saved from the web/);
    expect(one).toMatch(/Remove it from the selection/);
    const many = blockedMessage([{ id: "a", reason: "third_party_saved" }, { id: "b", reason: "third_party_saved" }, { id: "c", reason: "hotlinked" }]);
    expect(many).toMatch(/^3 images/);
    expect(many).toMatch(/2 saved from the web/);
    expect(many).toMatch(/1 hotlinked stock/);
    expect(many).toMatch(/Remove them/);
  });
});
