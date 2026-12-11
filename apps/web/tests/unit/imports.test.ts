import { afterEach, describe, expect, it, vi } from "vitest";
import JSZip from "jszip";
import sharp from "sharp";
import { readZipImages } from "@/lib/imports/zip";
import { openverseAttribution, openverseDetail, openverseSearch } from "@/lib/stock";

async function jpeg(color: string) {
  return sharp({ create: { width: 64, height: 64, channels: 3, background: color } }).jpeg().toBuffer();
}

describe("ZIP import", () => {
  it("reads images, applies a manifest, rejects unsafe URLs and skips non-images", async () => {
    const zip = new JSZip();
    zip.file("export/a.jpg", await jpeg("#ff0000"));
    zip.file("export/b.jpg", await jpeg("#00ff00"));
    zip.file("export/notes.pdf", "pdf");
    zip.file("__MACOSX/export/._a.jpg", "junk");
    zip.file("export/meta.json", JSON.stringify([{ filename: "a.jpg", url: "https://x.test/a.jpg", source: "https://x.test/p", title: "A" }, { file: "b.jpg", url: "javascript:alert(1)" }]));
    const { images, skipped } = await readZipImages(await zip.generateAsync({ type: "nodebuffer" }));
    expect(images.map((i) => i.name).sort()).toEqual(["a.jpg", "b.jpg"]);
    const a = images.find((i) => i.name === "a.jpg")!;
    expect(a.meta).toMatchObject({ sourceUrl: "https://x.test/a.jpg", sourcePageUrl: "https://x.test/p", title: "A" });
    expect(images.find((i) => i.name === "b.jpg")!.meta.sourceUrl).toBeUndefined();
    expect(skipped).toEqual([{ name: "notes.pdf", reason: "not an image" }]);
  });

  it("caps decompressed entry size", async () => {
    const zip = new JSZip();
    zip.file("huge.png", Buffer.alloc(21 * 1024 * 1024));
    const { images, skipped } = await readZipImages(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
    expect(images).toHaveLength(0);
    expect(skipped[0]?.reason).toMatch(/20MB/);
  });
});

describe("Openverse licence gating", () => {
  afterEach(() => vi.unstubAllGlobals());
  const img = (license: string) => ({ id: "0a1b2c3d-0000-4000-8000-000000000000", title: "t", url: "https://img.test/x.jpg", license, creator: "c" });

  it("searches CC0 + public domain only by default", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ result_count: 2, page_count: 1, results: [img("cc0"), img("by-nc")] })));
    vi.stubGlobal("fetch", fetchMock);
    const r = await openverseSearch("sea", 1, false);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("license=cc0%2Cpdm");
    expect(r.results.map((x) => x.license)).toEqual(["cc0"]);
  });

  it("re-verifies licence server-side before import", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(img("by-sa")))));
    await expect(openverseDetail("0a1b2c3d-0000-4000-8000-000000000000", true)).rejects.toThrow(/not allowed/);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(img("pdm")))));
    await expect(openverseDetail("0a1b2c3d-0000-4000-8000-000000000000", false)).resolves.toMatchObject({ atelierLicense: "cc0" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(img("by")))));
    await expect(openverseDetail("0a1b2c3d-0000-4000-8000-000000000000", false)).rejects.toThrow(/not allowed/);
    await expect(openverseDetail("0a1b2c3d-0000-4000-8000-000000000000", true)).resolves.toMatchObject({ atelierLicense: "cc_by" });
  });
});

describe("Openverse attribution", () => {
  const base = { id: "x", url: "https://example.org/a.jpg", title: "Sea", creator: "Ann" };
  it("uses Openverse's own attribution when present", () => {
    expect(openverseAttribution({ ...base, license: "cc0", attribution: "Sea by Ann, CC0" })).toBe("Sea by Ann, CC0");
  });
  it("words CC0, PDM and BY correctly", () => {
    expect(openverseAttribution({ ...base, license: "cc0", license_version: "1.0" })).toBe('"Sea" by Ann is marked with CC0 1.0.');
    expect(openverseAttribution({ ...base, license: "pdm" })).toBe('"Sea" by Ann is marked with Public Domain Mark.');
    expect(openverseAttribution({ ...base, license: "by", license_version: "4.0" })).toBe('"Sea" by Ann is marked with CC BY 4.0.');
  });
});
