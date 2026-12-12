import "server-only";
/** CSV import: preview (nothing is written) and commit. Both run the same parsing and mapping. */
import { badRequest } from "../http";
import { parseCsv } from "./csv";
import { detectExport, FIELDS, mapRows, mappingFor, missingRequired, PLATFORM_LABEL, type Mapping, type Platform } from "./detect";
import { storeRows, type StoreResult } from "./repo";
import { MAX_CSV_ROWS, type ImportRequest } from "./schemas";

function prepare(req: Pick<ImportRequest, "csv" | "platform" | "mapping">) {
  const rows = parseCsv(req.csv);
  if (rows.length < 2) throw badRequest("This file has no data rows");
  if (rows.length > MAX_CSV_ROWS) throw badRequest(`This file has more than ${MAX_CSV_ROWS.toLocaleString("en-US")} rows. Export a shorter date range.`);
  const detected = detectExport(rows);
  const platform: Platform = req.platform ?? detected.platform;
  // A hand-edited mapping wins; otherwise use the platform's own column names.
  let mapping: Mapping = req.mapping ?? (platform === detected.platform ? detected.mapping : mappingFor(platform, detected.headers));
  mapping = Object.fromEntries(Object.entries(mapping).filter(([f, h]) => (FIELDS as readonly string[]).includes(f) && h && detected.headers.includes(h))) as Mapping;
  const missing = missingRequired(platform, mapping);
  const result = missing.length ? null : mapRows(rows, { ...detected, platform }, mapping);
  return { rows, detected, platform, mapping, missing, result };
}

export function previewImport(req: Pick<ImportRequest, "csv" | "platform" | "mapping">) {
  const { detected, platform, mapping, missing, result } = prepare(req);
  const creatives = new Set(result?.rows.map((r) => r.key) ?? []);
  const days = result?.rows.map((r) => r.day).sort() ?? [];
  return {
    detected: { platform: detected.platform, label: PLATFORM_LABEL[detected.platform], confidence: detected.confidence },
    platform,
    headers: detected.headers.filter((h) => h.length > 0),
    mapping,
    missing,
    ready: missing.length === 0 && (result?.rows.length ?? 0) > 0,
    summary: result ? {
      rows_total: result.totalRows, rows_ready: result.rows.length, rows_skipped: result.skipped.length, creatives: creatives.size,
      first_day: days[0] ?? null, last_day: days.at(-1) ?? null,
      spend: result.rows.reduce((s, r) => s + r.spend, 0), impressions: result.rows.reduce((s, r) => s + r.impressions, 0),
      conversions: result.rows.reduce((s, r) => s + r.conversions, 0),
      revenue: result.rows.some((r) => r.revenue !== null) ? result.rows.reduce((s, r) => s + (r.revenue ?? 0), 0) : null,
    } : null,
    sample: result?.rows.slice(0, 8) ?? [],
    skipped: result?.skipped.slice(0, 20) ?? [],
    warnings: result?.warnings ?? [],
  };
}
export type ImportPreview = ReturnType<typeof previewImport>;

export async function commitImport(userId: string, req: ImportRequest): Promise<StoreResult & { platform: Platform; warnings: string[] }> {
  const { platform, mapping, missing, result } = prepare(req);
  if (missing.length || !result) throw badRequest(`Map these columns first: ${missing.join(", ")}`);
  if (result.rows.length === 0) throw badRequest("No rows could be read. Check the date and number columns.");
  const stored = await storeRows({
    workspaceId: req.workspace_id, userId, platform, source: "csv", fileName: req.file_name?.slice(0, 300) ?? null,
    rows: result.rows, skipped: result.skipped.length, totalRows: result.totalRows, mapping,
  });
  return { ...stored, platform, warnings: result.warnings };
}
