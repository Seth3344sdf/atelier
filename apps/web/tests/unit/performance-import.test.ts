import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { csvCell, detectDelimiter, parseCsv, parseDay, parseNumber, toCsv } from "@/lib/performance/csv";
import { detectExport, mapRows, mappingFor, missingRequired } from "@/lib/performance/detect";
import { atelierTag, extractAtelierIds, matchCreative } from "@/lib/performance/match";

const sample = (name: string) => readFileSync(fileURLToPath(new URL(`../../public/samples/${name}`, import.meta.url)), "utf8");

describe("csv", () => {
  it("parses quotes, embedded commas, newlines, BOM and CRLF", () => {
    const rows = parseCsv('\uFEFFa,b,c\r\n"x, y","he said ""hi""","line1\nline2"\r\n\r\n1,2,3\r\n');
    expect(rows).toEqual([["a", "b", "c"], ["x, y", 'he said "hi"', "line1\nline2"], ["1", "2", "3"]]);
  });
  it("detects semicolon and tab delimiters", () => {
    expect(detectDelimiter("a;b;c\n1;2;3")).toBe(";");
    expect(detectDelimiter("a\tb\tc")).toBe("\t");
    expect(parseCsv("a;b\n1,5;2")).toEqual([["a", "b"], ["1,5", "2"]]);
  });
  it("reads money, thousands, European decimals and percentages", () => {
    expect(parseNumber("$1,234.56")).toBe(1234.56);
    expect(parseNumber("1.234,56 €")).toBe(1234.56);
    expect(parseNumber("12,5")).toBe(12.5);
    expect(parseNumber("12,345")).toBe(12345);
    expect(parseNumber("2.4%")).toBe(2.4);
    expect(parseNumber("--")).toBeNull();
    expect(parseNumber("")).toBeNull();
    expect(parseNumber("-5")).toBeNull();
  });
  it("reads the date formats ad platforms export", () => {
    expect(parseDay("2026-11-03")).toBe("2026-11-03");
    expect(parseDay("2026-11-03 14:22:11 -0500")).toBe("2026-11-03");
    expect(parseDay("11/03/2026")).toBe("2026-11-03");
    expect(parseDay("25/03/2026")).toBe("2026-03-25");
    expect(parseDay("03.11.2026")).toBe("2026-11-03");
    expect(parseDay("Nov 3, 2026")).toBe("2026-11-03");
    expect(parseDay("2026-02-30")).toBeNull();
    expect(parseDay("yesterday")).toBeNull();
  });
  it("neutralises spreadsheet formulas on export", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell(-5)).toBe("-5");
    expect(toCsv([["a", 'b"c'], [1, null]])).toBe('a,"b""c"\n1,\n');
  });
});

describe("export detection", () => {
  it("recognises the Meta sample and maps every row", () => {
    const rows = parseCsv(sample("meta-ads-sample.csv"));
    const det = detectExport(rows);
    expect(det.platform).toBe("meta");
    expect(det.confidence).toBe("high");
    expect(det.mapping).toMatchObject({ date: "Day", creative_id: "Ad ID", creative_name: "Ad name", spend: "Amount spent (USD)", clicks: "Link clicks", conversions: "Purchases", revenue: "Purchases conversion value", frequency: "Frequency" });
    const r = mapRows(rows, det, det.mapping);
    expect(r.rows).toHaveLength(280);
    expect(r.skipped).toHaveLength(0);
    expect(new Set(r.rows.map((x) => x.key)).size).toBe(10);
    expect(r.rows[0]).toMatchObject({ day: "2026-10-01", key: "120210000000000", name: "Linen shirt - studio white", spend: 36.98, impressions: 4227, clicks: 59 });
    expect(r.warnings.join(" ")).toMatch(/new customers/);
  });

  it("recognises the generic sample with audiences, file names and new customers", () => {
    const rows = parseCsv(sample("generic-sample.csv"));
    const det = detectExport(rows);
    expect(det.platform).toBe("generic");
    const r = mapRows(rows, det, det.mapping);
    expect(r.rows).toHaveLength(336);
    expect(new Set(r.rows.map((x) => x.audience))).toEqual(new Set(["Women 25-34", "Women 35-44"]));
    expect(r.rows[0]!.file_name).toBe("serum-dropper-macro.jpg");
    expect(r.rows[0]!.new_customers).toBe(2);
    expect(r.warnings).toHaveLength(0);
  });

  it("recognises TikTok column names", () => {
    const rows = parseCsv("By Day,Ad name,Ad ID,Campaign name,Ad group name,Cost,Impressions,Clicks (destination),Conversions,Total purchase value,Frequency,Currency\n2026-10-01,Hook A,77,C1,G1,12.50,1000,30,2,80.00,1.2,USD\n");
    const det = detectExport(rows);
    expect(det.platform).toBe("tiktok");
    const r = mapRows(rows, det, det.mapping);
    expect(r.rows[0]).toMatchObject({ key: "77", spend: 12.5, clicks: 30, conversions: 2, revenue: 80, adset: "G1", currency: "USD" });
  });

  it("skips Google's title lines and total rows", () => {
    const rows = parseCsv('Ad report\n"October 1, 2026 - October 28, 2026"\nDay,Campaign,Ad group,Ad name,Ad ID,Currency code,Impr.,Clicks,Cost,Conversions,Conv. value\n2026-10-01,Brand,Group,Responsive 1,555,USD,"1,200",36,14.20,2.00,90.00\nTotal: Account,,,,,USD,"1,200",36,14.20,2.00,90.00\n');
    const det = detectExport(rows);
    expect(det.platform).toBe("google");
    expect(det.headerRow).toBe(2);
    const r = mapRows(rows, det, det.mapping);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ key: "555", impressions: 1200, spend: 14.2, revenue: 90 });
  });

  it("collapses a Shopify orders export to one row per day and discount code", () => {
    const rows = parseCsv("Name,Email,Financial Status,Created at,Total,Discount Code,Lineitem name,Currency\n#1001,a@x.test,paid,2026-10-02 10:00:00 -0400,50.00,SHIRT10,Shirt,USD\n#1001,a@x.test,,2026-10-02 10:00:00 -0400,,SHIRT10,Tote,USD\n#1002,b@x.test,paid,2026-10-02 12:00:00 -0400,30.00,SHIRT10,Mug,USD\n#1003,c@x.test,paid,2026-10-03 09:00:00 -0400,20.00,,Mug,USD\n");
    const det = detectExport(rows);
    expect(det.platform).toBe("shopify");
    const r = mapRows(rows, det, det.mapping);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ day: "2026-10-02", name: "SHIRT10", conversions: 2, revenue: 80, spend: 0, impressions: 0 });
    expect(r.skipped).toEqual([{ line: 5, reason: "No UTM content or discount code" }]);
  });

  it("recognises a Shopify UTM sales report", () => {
    const rows = parseCsv("Day,UTM campaign,UTM content,Orders,Total sales,New customers\n2026-10-02,spring,Linen shirt - beach morning,4,248.00,3\n");
    const det = detectExport(rows);
    expect(det.platform).toBe("shopify");
    expect(mapRows(rows, det, det.mapping).rows[0]).toMatchObject({ name: "Linen shirt - beach morning", conversions: 4, revenue: 248, new_customers: 3 });
  });

  it("says which required columns are missing and accepts a manual mapping", () => {
    const rows = parseCsv("When,Thing,Money,Views\n2026-10-01,A,10,1000\n");
    const det = detectExport(rows);
    expect(missingRequired("generic", det.mapping).sort()).toEqual(["creative_name", "date", "impressions", "spend"]);
    const manual = { date: "When", creative_name: "Thing", spend: "Money", impressions: "Views" };
    expect(missingRequired("generic", manual)).toEqual([]);
    expect(mapRows(rows, det, manual).rows[0]).toMatchObject({ day: "2026-10-01", key: "name:a", spend: 10, impressions: 1000 });
  });

  it("adds breakdown rows together and averages frequency by impressions", () => {
    const rows = parseCsv("date,ad_name,spend,impressions,clicks,frequency\n2026-10-01,A,10,1000,10,1.0\n2026-10-01,A,5,3000,20,2.0\n2026-10-01,A,1,10,50,1\nbad,A,1,1,0,1\n");
    const det = detectExport(rows);
    const r = mapRows(rows, det, det.mapping);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ spend: 15, impressions: 4000, clicks: 30 });
    expect(r.rows[0]!.frequency).toBeCloseTo(1.75);
    expect(r.skipped.map((s) => s.reason)).toEqual(["More clicks than impressions", "No readable date"]);
  });

  it("maps only one field per column", () => {
    const m = mappingFor("generic", ["date", "ad", "spend", "impressions"]);
    expect(Object.values(m).filter((h) => h === "ad")).toHaveLength(1);
  });
});

describe("matching ads to images", () => {
  const assets = [
    { id: "3f2a9c1e-0000-4000-8000-000000000001", title: "serum-dropper-macro.jpg" },
    { id: "3f2a9c1e-ffff-4000-8000-000000000002", title: "Linen Shirt Beach Morning.png" },
    { id: "aa000000-0000-4000-8000-000000000003", title: "dup.jpg" },
    { id: "bb000000-0000-4000-8000-000000000004", title: "dup.jpg" },
  ];
  it("matches the Atelier tag and full ids first", () => {
    expect(atelierTag(assets[2]!.id)).toBe("atl-aa000000");
    expect(matchCreative({ external_id: "1", name: "brand_spring_ig_post_1080x1080_atl-aa000000", file_name: null }, assets)).toEqual({ assetId: assets[2]!.id, source: "auto_id" });
    expect(matchCreative({ external_id: "1", name: `x ${assets[3]!.id} y`, file_name: null }, assets)).toEqual({ assetId: assets[3]!.id, source: "auto_id" });
    expect(extractAtelierIds("batl-12345678 and atl-zzzzzzzz").prefixes).toEqual([]);
  });
  it("leaves an ambiguous short tag for the manual link", () => {
    expect(matchCreative({ external_id: "1", name: "ad atl-3f2a9c1e", file_name: null }, assets)).toBeNull();
  });
  it("matches the export's file name, then the ad name, ignoring case, punctuation and extension", () => {
    expect(matchCreative({ external_id: "9", name: "Serum", file_name: "C:\\ads\\Serum-Dropper-Macro.JPG" }, assets)).toEqual({ assetId: assets[0]!.id, source: "auto_file" });
    expect(matchCreative({ external_id: "9", name: "Linen shirt - beach morning", file_name: null }, assets)).toEqual({ assetId: assets[1]!.id, source: "auto_name" });
  });
  it("does not guess between two images with the same name", () => {
    expect(matchCreative({ external_id: "9", name: "dup", file_name: "dup.jpg" }, assets)).toBeNull();
    expect(matchCreative({ external_id: "9", name: "nothing like it", file_name: null }, assets)).toBeNull();
  });
});
