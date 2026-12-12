"use client";
/**
 * The workspace switcher, grouped: each agency with its client workspaces beneath it, then the
 * workspaces that stand alone. Drop-in replacement for the plain <select> in the sidebar:
 *
 *   <ClientSwitcher />            fetches the caller's workspaces itself
 *   <ClientSwitcher data={...} /> uses data the page already has
 */
import { useQuery } from "@tanstack/react-query";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

interface W { id: string; slug: string; name: string; client_name: string | null }
export interface Grouped {
  groups: { agency: W | null; clients: W[] }[];
  standalone: W[];
}

export function ClientSwitcher({ data, className, testId = "client-switcher" }: { data?: Grouped; className?: string; testId?: string }) {
  const ws = useWorkspace();
  const q = useQuery({ queryKey: ["workspace-groups"], queryFn: () => apiFetch<Grouped>("/api/agency/workspaces"), enabled: !data, staleTime: 60_000 });
  const d = data ?? q.data;
  return (
    <select
      aria-label="Workspace"
      data-testid={testId}
      className={cn("w-full rounded-md border border-border bg-white px-2.5 py-1.5 text-[13px] transition-colors hover:border-ink/30", className)}
      value={ws.slug}
      onChange={(e) => (window.location.href = `/w/${e.target.value}`)}
    >
      {!d && <option value={ws.slug}>{ws.name}</option>}
      {d?.groups.map((g) => (
        <optgroup key={g.agency?.id} label={`${g.agency?.name ?? "Agency"} and clients`}>
          {g.agency && <option value={g.agency.slug}>{g.agency.name} (agency)</option>}
          {g.clients.map((c) => <option key={c.id} value={c.slug}>{c.client_name ?? c.name}</option>)}
        </optgroup>
      ))}
      {d && d.standalone.length > 0 && (d.groups.length > 0
        ? <optgroup label="Other workspaces">{d.standalone.map((w) => <option key={w.id} value={w.slug}>{w.name}</option>)}</optgroup>
        : d.standalone.map((w) => <option key={w.id} value={w.slug}>{w.name}</option>))}
    </select>
  );
}
