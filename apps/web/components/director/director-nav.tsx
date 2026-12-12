"use client";
/** The row of links shared by the Director pages. */
import Link from "next/link";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

export type DirectorSection = "directions" | "compare" | "insights";
const SECTIONS: { key: DirectorSection; label: string; path: string }[] = [
  { key: "directions", label: "Directions", path: "" },
  { key: "compare", label: "Designer and client", path: "/compare" },
  { key: "insights", label: "Patterns and rejections", path: "/insights" },
];

export function DirectorNav({ current }: { current: DirectorSection }) {
  const ws = useWorkspace();
  return (
    <nav aria-label="Director sections" className="-mt-2 mb-10 flex flex-wrap gap-x-6 gap-y-2 border-b border-border text-sm">
      {SECTIONS.map((s) => (
        <Link key={s.key} href={`/w/${ws.slug}/director${s.path}`} aria-current={current === s.key ? "page" : undefined} data-testid={`director-nav-${s.key}`}
          className={cn("-mb-px border-b pb-2.5 transition-colors", current === s.key ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
          {s.label}
        </Link>
      ))}
    </nav>
  );
}

/** "Written by Claude" or, honestly, "Basic version". */
export function SourceNote({ source, basic }: { source: "claude" | "local"; basic: string }) {
  return source === "claude"
    ? <span className="eyebrow text-muted-foreground" data-testid="source-claude">Written by Claude</span>
    : <span className="eyebrow text-warning" data-testid="source-local" title={basic}>Basic version · {basic}</span>;
}
