"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Images, LayoutGrid, Wand2, Sparkles, Megaphone, Download, Settings, Shield, Coins } from "lucide-react";
import { cn, apiFetch } from "@/lib/utils";
import { useWorkspace } from "./workspace-context";
import { Wordmark } from "@/components/ui/retro";

const NAV = [
  { href: "library", label: "Library", icon: Images },
  { href: "boards", label: "Boards", icon: LayoutGrid },
  { href: "studio", label: "Studio", icon: Wand2 },
  { href: "taste", label: "Taste", icon: Sparkles },
  { href: "campaigns", label: "Campaigns", icon: Megaphone },
  { href: "exports", label: "Exports", icon: Download },
  { href: "settings", label: "Settings", icon: Settings },
];

export function Sidebar({ workspaces, isAdmin }: { workspaces: { slug: string; name: string }[]; isAdmin: boolean }) {
  const ws = useWorkspace();
  const path = usePathname();
  const { data } = useQuery({
    queryKey: ["credits", ws.id],
    queryFn: () => apiFetch<{ credits: number }>(`/api/workspaces/${ws.id}/credits`),
    initialData: { credits: ws.credits },
    refetchInterval: 20_000,
  });
  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-background">
      <div className="px-5 pb-4 pt-5">
        <Link href="/" aria-label="Atelier home"><Wordmark /></Link>
        <select
          aria-label="Workspace"
          className="mt-6 w-full rounded-full border border-border bg-white px-3 py-1.5 text-sm transition-colors hover:border-ink/30"
          value={ws.slug}
          onChange={(e) => (window.location.href = `/w/${e.target.value}/library`)}
        >
          {workspaces.map((w) => <option key={w.slug} value={w.slug}>{w.name}</option>)}
        </select>
      </div>
      <nav className="flex-1 space-y-0.5 px-3 py-2">
        {NAV.map((n) => {
          const href = `/w/${ws.slug}/${n.href}`;
          const active = path.startsWith(href);
          return (
            <Link
              key={n.href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-3 rounded-full px-3 py-2 text-sm transition-colors",
                active ? "bg-white font-medium text-ink shadow-soft" : "text-muted-foreground hover:bg-muted/70 hover:text-ink",
              )}
            >
              <n.icon className="size-4" strokeWidth={1.75} />
              <span className="flex-1">{n.label}</span>
              {active && <span aria-hidden className="size-1.5 rounded-full bg-signal" />}
            </Link>
          );
        })}
        {isAdmin && (
          <Link href="/admin" className="flex items-center gap-3 rounded-full px-3 py-2 text-sm text-muted-foreground hover:bg-muted/70 hover:text-ink"><Shield className="size-4" strokeWidth={1.75} /> Admin</Link>
        )}
      </nav>
      <div className="space-y-3 border-t border-border px-5 py-4 text-sm">
        <Link href={`/w/${ws.slug}/settings?tab=billing`} className="flex items-center justify-between rounded-md" data-testid="credits">
          <span className="flex items-center gap-2"><Coins className="size-4 text-accent" strokeWidth={1.75} /> {data.credits} credits</span>
          <span className="text-xs text-muted-foreground">Top up</span>
        </Link>
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="truncate">{ws.userEmail}</span>
          <form action="/api/auth/logout" method="post"><button className="shrink-0 underline underline-offset-2 hover:text-ink">Sign out</button></form>
        </div>
      </div>
    </aside>
  );
}
