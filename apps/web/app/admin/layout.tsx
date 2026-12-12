import Link from "next/link";
import { requireAdmin } from "@/lib/auth/session";
import { listWorkspaces } from "@/lib/workspace";

export const metadata = { title: "Admin · Atelier" };

const NAV = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/takedowns", label: "Takedowns" },
  { href: "/admin/users", label: "Users" },
  { href: "/admin/concierge", label: "Concierge" },
  { href: "/admin/feedback", label: "Feedback" },
  { href: "/admin/pilot", label: "First 50 brands" },
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requireAdmin();
  const ws = (await listWorkspaces(user.id))[0];
  return (
    <div className="min-h-screen">
      <header className="flex items-center gap-6 border-b bg-white px-6 py-3">
        <Link href="/admin" className="font-serif text-[22px] leading-tight">Atelier admin</Link>
        <nav className="flex gap-1 text-sm" aria-label="Admin">
          {NAV.map((n) => <Link key={n.href} href={n.href} className="rounded-md px-3 py-1.5 hover:bg-muted">{n.label}</Link>)}
        </nav>
        <span className="ml-auto text-xs text-muted-foreground">{user.email}</span>
        {ws && <Link href={`/w/${ws.slug}/library`} className="text-sm underline">Back to app</Link>}
      </header>
      <main className="mx-auto max-w-6xl px-6 py-8">{children}</main>
    </div>
  );
}
