"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useWorkspace } from "@/components/shell/workspace-context";
import { cn } from "@/lib/utils";

const TABS = [
  { path: "", label: "Overview" },
  { path: "/insights", label: "Insights" },
  { path: "/tests", label: "Tests" },
  { path: "/audiences", label: "Audiences" },
  { path: "/benchmarks", label: "Benchmarks" },
  { path: "/import", label: "Import" },
];

/** Section navigation shared by every performance page. */
export function PerformanceNav() {
  const ws = useWorkspace();
  const pathname = usePathname();
  const base = `/w/${ws.slug}/performance`;
  return (
    <nav aria-label="Performance sections" className="mb-8 flex flex-wrap gap-1 border-b border-border" data-testid="performance-nav">
      {TABS.map((t) => {
        const href = `${base}${t.path}`;
        const on = t.path === "" ? pathname === base || pathname.startsWith(`${base}/creatives`) : pathname.startsWith(href);
        return (
          <Link key={t.path} href={href} aria-current={on ? "page" : undefined}
            className={cn("-mb-px border-b-2 px-3 py-2 text-sm transition-colors", on ? "border-ink text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** A number with the sample it rests on underneath. */
export function Stat({ label, value, note, testId }: { label: string; value: string; note?: string; testId?: string }) {
  return (
    <div className="rounded-lg border border-border bg-white p-4" data-testid={testId}>
      <p className="eyebrow text-muted-foreground">{label}</p>
      <p className="mt-2 font-serif text-[30px] leading-none tabular-nums">{value}</p>
      {note && <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{note}</p>}
    </div>
  );
}

export function SourceBadge({ source }: { source: "claude" | "local" | null | undefined }) {
  if (!source) return null;
  return (
    <span className="eyebrow rounded-sm border border-border px-1.5 py-0.5 text-muted-foreground" data-testid="source-badge" title={source === "claude" ? "Written by Claude from the numbers shown" : "Basic templated wording: Claude was not used"}>
      {source === "claude" ? "Written by Claude" : "Basic summary"}
    </span>
  );
}
