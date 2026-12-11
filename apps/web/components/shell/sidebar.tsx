"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { House, Images, LayoutGrid, Wand2, Sparkles, Megaphone, Download, Settings, Shield, Coins } from "lucide-react";
import { cn, apiFetch } from "@/lib/utils";
import { useWorkspace } from "./workspace-context";
import { Wordmark } from "@/components/ui/retro";

// Verbs and nouns a brand team already uses; routes are unchanged.
const NAV = [
  { href: "", label: "Home", icon: House },
  { href: "studio", label: "Create", icon: Wand2 },
  { href: "library", label: "Library", icon: Images },
  { href: "boards", label: "Boards", icon: LayoutGrid },
  { href: "campaigns", label: "Campaigns", icon: Megaphone },
  { href: "taste", label: "Brand", icon: Sparkles },
];
const MORE = [
  { href: "exports", label: "Exports", icon: Download },
  { href: "settings", label: "Settings", icon: Settings },
];

export function Sidebar({ workspaces, isAdmin }: { workspaces: { slug: string; name: string }[]; isAdmin: boolean }) {
  const ws = useWorkspace();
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
          onChange={(e) => (window.location.href = `/w/${e.target.value}`)}
        >
          {workspaces.map((w) => <option key={w.slug} value={w.slug}>{w.name}</option>)}
        </select>
      </div>
      <nav className="flex-1 space-y-0.5 px-3 py-2">
        {NAV.map((n) => <NavItem key={n.href} {...n} />)}
        <p className="px-3 pb-1 pt-6 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80">Workspace</p>
        {MORE.map((n) => <NavItem key={n.href} {...n} />)}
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

function NavItem({ href: sub, label, icon: Icon }: { href: string; label: string; icon: typeof House }) {
  const ws = useWorkspace();
  const path = usePathname();
  const href = sub ? `/w/${ws.slug}/${sub}` : `/w/${ws.slug}`;
  const active = sub ? path.startsWith(href) : path === href;
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-3 rounded-full px-3 py-2 text-sm transition-colors",
        active ? "bg-white font-medium text-ink shadow-soft" : "text-muted-foreground hover:bg-muted/70 hover:text-ink",
      )}
    >
      <Icon className="size-4" strokeWidth={1.75} />
      <span className="flex-1">{label}</span>
      {active && <span aria-hidden className="size-1.5 rounded-full bg-signal" />}
    </Link>
  );
}
