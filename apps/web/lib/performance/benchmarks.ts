/**
 * Industry benchmarks from opted-in workspaces only (pure aggregation).
 *
 * What is shared: three rates per workspace per platform (CTR, CVR, ROAS) over the last 90 days.
 * Never images, text, names, spend or revenue amounts. A cell (industry x platform) is shown only
 * when at least MIN_WORKSPACES opted-in workspaces contribute, each with MIN_IMPRESSIONS or more,
 * and then only as the median and the middle half (25th-75th percentile) so no single brand can
 * be read off. Nothing is stored: opting out removes a workspace from the next calculation.
 */
import { median, quantile } from "./stats";

export const BENCHMARK = { minWorkspaces: 5, minImpressions: 1000, days: 90 } as const;
export const INDUSTRIES = ["fashion", "beauty", "food_drink", "home", "health_wellness", "electronics", "services", "other"] as const;
export type Industry = (typeof INDUSTRIES)[number];
export const INDUSTRY_LABEL: Record<Industry, string> = {
  fashion: "Fashion and accessories",
  beauty: "Beauty and personal care",
  food_drink: "Food and drink",
  home: "Home and living",
  health_wellness: "Health and wellness",
  electronics: "Electronics",
  services: "Services",
  other: "Other",
};

export interface WorkspaceCell {
  workspace_id: string;
  industry: string;
  platform: string;
  impressions: number;
  clicks: number;
  conversions: number;
  spend_with_revenue: number;
  revenue: number | null;
}
export interface Band {
  median: number;
  p25: number;
  p75: number;
}
export interface BenchmarkCell {
  industry: string;
  platform: string;
  /** Number of contributing workspaces, only reported when the cell is shown. */
  workspaces: number | null;
  shown: boolean;
  ctr: Band | null;
  cvr: Band | null;
  roas: Band | null;
}

function band(xs: number[]): Band | null {
  if (xs.length < BENCHMARK.minWorkspaces) return null;
  return { median: median(xs)!, p25: quantile(xs, 0.25)!, p75: quantile(xs, 0.75)! };
}

export function aggregateBenchmarks(rows: WorkspaceCell[], industry: string, platforms: string[]): BenchmarkCell[] {
  return platforms.map((platform) => {
    const cell = rows.filter((r) => r.industry === industry && r.platform === platform && r.impressions >= BENCHMARK.minImpressions);
    const ids = new Set(cell.map((r) => r.workspace_id));
    if (ids.size < BENCHMARK.minWorkspaces) return { industry, platform, workspaces: null, shown: false, ctr: null, cvr: null, roas: null };
    return {
      industry, platform, workspaces: ids.size, shown: true,
      ctr: band(cell.map((r) => r.clicks / r.impressions)),
      cvr: band(cell.filter((r) => r.clicks > 0).map((r) => r.conversions / r.clicks)),
      roas: band(cell.filter((r) => r.revenue !== null && r.spend_with_revenue > 0).map((r) => r.revenue! / r.spend_with_revenue)),
    };
  });
}
