"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Building2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, ErrorState, Input, Label, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { ClientSwitcher, type Grouped } from "./client-switcher";

interface Info extends Grouped {
  workspace: { id: string; name: string; client_name: string | null; brand_accent: string | null; agency: { id: string; name: string; slug: string | null } | null };
  clients: { id: string; slug: string; name: string; client_name: string | null; created_at: string }[];
  can_manage: boolean;
}

/** Settings → Clients: client workspaces of an agency, the grouped switcher, and the presentation colour. */
export function ClientsTab() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const key = ["agency-workspaces", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Info>(`/api/agency/workspaces?workspace_id=${ws.id}`) });
  const [name, setName] = useState("");
  const [accent, setAccent] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const isClient = Boolean(d.workspace.agency);
  const colour = accent ?? d.workspace.brand_accent ?? "#e6bf66";

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy("create");
    try {
      const r = await apiFetch<{ slug: string }>("/api/agency/workspaces", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, client_name: name.trim() }) });
      toast.success(`${name.trim()} workspace created`);
      window.location.href = `/onboarding?ws=${r.slug}`;
    } catch (err) {
      toast.error(err);
      setBusy(null);
    }
  }
  async function patch(body: Record<string, unknown>, ok: string) {
    setBusy("patch");
    try {
      await apiFetch("/api/agency/workspaces", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, ...body }) });
      toast.success(ok);
      void qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-6" data-testid="clients-tab">
      <Card className="grid gap-3 p-6">
        <h2 className="font-serif text-[26px] leading-tight">Your workspaces</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">Each client gets a separate workspace with its own library, brand kit, taste profile, members and credits. Nothing crosses between them: grouping only decides how they are listed.</p>
        <div className="max-w-sm"><ClientSwitcher data={d} /></div>
      </Card>

      {isClient ? (
        <Card className="grid gap-3 p-6" data-testid="client-of">
          <h2 className="font-serif text-[26px] leading-tight">Client of {d.workspace.agency!.name}</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">Review links, briefs and presentations from this workspace carry {d.workspace.agency!.name}&apos;s name. The agency&apos;s other clients cannot see this workspace, and its members cannot see theirs.</p>
          {d.can_manage && <div><Button variant="outline" size="sm" loading={busy === "patch"} onClick={() => window.confirm("Detach this workspace from the agency? It becomes a standalone workspace; nothing is deleted.") && patch({ agency_workspace_id: null }, "Detached from the agency")} data-testid="detach-client">Detach from the agency</Button></div>}
        </Card>
      ) : (
        <Card className="grid gap-4 p-6">
          <div>
            <h2 className="font-serif text-[26px] leading-tight">Client workspaces</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Use this workspace as your agency and add one workspace per client.</p>
          </div>
          {d.clients.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-5 text-sm text-muted-foreground" data-testid="clients-empty"><Building2 className="mb-2 size-4" strokeWidth={1.5} />No client workspaces yet.</p>
          ) : (
            <ul className="divide-y divide-border rounded-md border border-border" data-testid="client-list">
              {d.clients.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm" data-testid="client-row">
                  <span className="truncate">{c.client_name ?? c.name}</span>
                  <a href={`/w/${c.slug}`} className="shrink-0 underline underline-offset-2">Open</a>
                </li>
              ))}
            </ul>
          )}
          {d.can_manage ? (
            <form onSubmit={create} className="flex flex-wrap items-end gap-2">
              <div className="grid min-w-52 flex-1 gap-1.5"><Label htmlFor="client-name">New client workspace</Label><Input id="client-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Client or brand name" data-testid="client-name" /></div>
              <Button type="submit" loading={busy === "create"} disabled={name.trim().length < 2} data-testid="create-client"><Plus /> Create</Button>
              <p className="w-full text-xs text-muted-foreground">You become its owner. It starts empty, with no credits of its own, and opens on the brand setup.</p>
            </form>
          ) : <p className="text-sm text-muted-foreground">Only an owner or administrator can add client workspaces.</p>}
        </Card>
      )}

      {!isClient && (
        <Card className="grid gap-3 p-6">
          <h2 className="font-serif text-[26px] leading-tight">Presentation colour</h2>
          <p className="max-w-2xl text-sm text-muted-foreground">Presentations and briefs carry your name, your logo (from the Brand kit) and this accent colour. They never show Atelier branding.</p>
          <div className="flex flex-wrap items-center gap-3">
            <input type="color" aria-label="Accent colour" value={colour} onChange={(e) => setAccent(e.target.value)} disabled={!d.can_manage} className="h-9 w-14 cursor-pointer rounded-md border border-border bg-transparent" data-testid="accent-input" />
            <span className="font-mono text-[13px]">{colour.toUpperCase()}</span>
            {d.can_manage && <Button size="sm" variant="outline" loading={busy === "patch"} disabled={accent === null || accent === d.workspace.brand_accent} onClick={() => patch({ brand_accent: accent }, "Accent colour saved")} data-testid="accent-save">Save</Button>}
            {d.can_manage && d.workspace.brand_accent && <Button size="sm" variant="ghost" onClick={() => { setAccent(null); void patch({ brand_accent: null }, "Using the brand kit's primary colour"); }}>Use the brand kit colour</Button>}
          </div>
        </Card>
      )}
    </div>
  );
}
