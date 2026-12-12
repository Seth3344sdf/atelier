"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { House, Images, LayoutGrid, Wand2, Sparkles, Megaphone, Download, Settings, Shield, Coins, ChartNoAxesColumn, ClipboardCheck, History, Compass } from "lucide-react";
import { cn, apiFetch } from "@/lib/utils";
import { useWorkspace } from "./workspace-context";
import { Wordmark } from "@/components/ui/wordmark";
import { ClientSwitcher } from "@/components/agency/client-switcher";

// Verbs and nouns a brand team already uses; routes are unchanged.
const NAV = [
  { href: "", label: "Home", icon: House },
  { href: "studio", label: "Create", icon: Wand2 },
  { href: "library", label: "Library", icon: Images },
  { href: "boards", label: "Boards", icon: LayoutGrid },
  { href: "campaigns", label: "Campaigns", icon: Megaphone },
  { href: "director", label: "Director", icon: Compass },
  { href: "taste", label: "Brand", icon: Sparkles },
];
const MORE: { href: string; label: string; icon: typeof House; adminOnly?: boolean }[] = [
  { href: "performance", label: "Performance", icon: ChartNoAxesColumn },
  { href: "approvals", label: "Approvals", icon: ClipboardCheck },
  // Owners and administrators only: the page's data is refused to everyone else.
  { href: "activity", label: "Activity", icon: History, adminOnly: true },
  { href: "exports", label: "Exports", icon: Download },
  { href: "settings", label: "Settings", icon: Settings },
];

export function Sidebar({ isAdmin, isWorkspaceAdmin }: { isAdmin: boolean; isWorkspaceAdmin: boolean }) {
  const ws = useWorkspace();
  const { data } = useQuery({
    queryKey: ["credits", ws.id],
    queryFn: () => apiFetch<{ credits: number }>(`/api/workspaces/${ws.id}/credits`),
    initialData: { credits: ws.credits },
    refetchInterval: 20_000,
  });
  return (
    <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-background">
      <div className="px-5 pb-4 pt-6">
        <Link href="/" aria-label="Atelier home"><Wordmark /></Link>
        {/* Grouped by agency and its client workspaces; falls back to the current workspace while it loads. */}
        <ClientSwitcher className="mt-6" testId="workspace-switcher" />
      </div>
      <nav className="flex-1 space-y-0.5 px-3 py-2">
        {NAV.map((n) => <NavItem key={n.href} {...n} />)}
        <p className="eyebrow px-3 pb-1.5 pt-7 text-muted-foreground">Workspace</p>
        {MORE.filter((n) => !n.adminOnly || isWorkspaceAdmin).map(({ adminOnly: _a, ...n }) => <NavItem key={n.href} {...n} />)}
        {isAdmin && (
          <Link href="/admin" className="flex items-center gap-3 rounded-md px-3 py-[7px] text-sm text-muted-foreground hover:bg-ink/[0.04] hover:text-ink"><Shield className="size-4" strokeWidth={1.5} /> Admin</Link>
        )}
      </nav>
      <div className="space-y-3 border-t border-border px-5 py-4 text-sm">
        <Link href={`/w/${ws.slug}/settings?tab=billing`} className="flex items-center justify-between rounded-md" data-testid="credits">
          <span className="flex items-center gap-2"><Coins className="size-4 text-muted-foreground" strokeWidth={1.5} /> {data.credits} {data.credits === 1 ? "credit" : "credits"}</span>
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
        "relative flex items-center gap-3 rounded-md px-3 py-[7px] text-sm transition-colors",
        active ? "bg-ink/[0.07] font-medium text-ink" : "text-muted-foreground hover:bg-ink/[0.04] hover:text-ink",
      )}
    >
      {active && <span aria-hidden className="bg-holo absolute inset-y-1.5 left-0 w-0.5 rounded-full" />}
      <Icon className="size-4" strokeWidth={1.5} />
      <span className="flex-1">{label}</span>
    </Link>
  );
}
