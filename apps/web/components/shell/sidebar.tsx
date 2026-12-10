"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Images, LayoutGrid, Wand2, Sparkles, Megaphone, Download, Settings, Shield, Coins } from "lucide-react";
import { cn, apiFetch } from "@/lib/utils";
import { useWorkspace } from "./workspace-context";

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
    <aside className="flex w-56 shrink-0 flex-col border-r bg-white">
      <div className="border-b p-4">
        <Link href="/" className="font-serif text-xl">Atelier</Link>
        <select
          aria-label="Workspace"
          className="mt-3 w-full rounded-md border bg-white px-2 py-1 text-sm"
          value={ws.slug}
          onChange={(e) => (window.location.href = `/w/${e.target.value}/library`)}
        >
          {workspaces.map((w) => <option key={w.slug} value={w.slug}>{w.name}</option>)}
        </select>
      </div>
      <nav className="flex-1 space-y-0.5 p-2">
        {NAV.map((n) => {
          const href = `/w/${ws.slug}/${n.href}`;
          const active = path.startsWith(href);
          return (
            <Link key={n.href} href={href} className={cn("flex items-center gap-2 rounded-md px-3 py-2 text-sm", active ? "bg-muted font-medium" : "hover:bg-muted/60")}>
              <n.icon className="size-4" /> {n.label}
            </Link>
          );
        })}
        {isAdmin && (
          <Link href="/admin" className="flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-muted/60"><Shield className="size-4" /> Admin</Link>
        )}
      </nav>
      <div className="border-t p-4 text-sm">
        <Link href={`/w/${ws.slug}/settings?tab=billing`} className="flex items-center gap-2" data-testid="credits">
          <Coins className="size-4 text-accent" /> <span>{data.credits} credits</span>
        </Link>
        <p className="mt-2 truncate text-xs text-muted-foreground">{ws.userEmail}</p>
        <form action="/api/auth/logout" method="post"><button className="mt-1 text-xs underline">Sign out</button></form>
      </div>
    </aside>
  );
}
