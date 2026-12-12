"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Check, Copy, Mail, Trash2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Input, Label, Select, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

type RoleName = "owner" | "administrator" | "creative_director" | "designer" | "editor" | "reviewer" | "client" | "viewer";
interface Members {
  role: "owner" | "editor" | "viewer";
  can_manage: boolean;
  is_owner: boolean;
  members: { user_id: string; email: string | null; full_name: string | null; role: string; title: RoleName; joined_at: string }[];
  invites: { id: string; email: string; role: string; title: RoleName; created_at: string; expires_at: string }[];
  roles: { id: RoleName; label: string; capabilities: string[] }[];
  capabilities: { id: string; label: string }[];
}

const ROLE_HINT: Record<Exclude<RoleName, "owner">, string> = {
  administrator: "Editor, plus people, policies and the activity log",
  creative_director: "Editor, and approves campaigns",
  designer: "Saves, generates, edits and exports",
  editor: "Saves, generates, edits and exports",
  reviewer: "Looks, comments, approves or asks for changes",
  client: "Looks, comments, approves or asks for changes",
  viewer: "Looks only",
};

export function MembersTab() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const key = ["members", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Members>(`/api/agency/members?workspace_id=${ws.id}`) });
  const [email, setEmail] = useState("");
  const [title, setTitle] = useState<Exclude<RoleName, "owner">>("editor");
  const [busy, setBusy] = useState(false);
  const [devLink, setDevLink] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data;
  const label = (r: RoleName) => d.roles.find((x) => x.id === r)?.label ?? r;
  // Only the owner can make or unmake an administrator.
  const assignable = d.roles.filter((r) => r.id !== "owner" && (d.is_owner || r.id !== "administrator")).map((r) => r.id as Exclude<RoleName, "owner">);

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await apiFetch<{ dev_invite_url?: string }>("/api/agency/members", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, email, title }) });
      toast.success(`Invite sent to ${email}`);
      setDevLink(r.dev_invite_url ?? null);
      setEmail("");
      void refresh();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }
  async function act(url: string, init: RequestInit, ok: string) {
    try {
      await apiFetch(url, init);
      toast.success(ok);
      void refresh();
    } catch (err) {
      toast.error(err);
    }
  }

  return (
    <div className="grid gap-6">
      {d.can_manage && (
        <Card className="grid gap-3 p-6">
          <h2 className="font-serif text-[26px] leading-tight">Invite someone</h2>
          <form onSubmit={invite} className="flex flex-wrap items-end gap-2">
            <div className="grid min-w-52 flex-1 gap-1.5">
              <Label htmlFor="invite-email">Email</Label>
              <Input id="invite-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@brand.com" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="invite-role">Role</Label>
              <Select id="invite-role" value={title} onChange={(e) => setTitle(e.target.value as Exclude<RoleName, "owner">)} data-testid="invite-role">
                {assignable.map((r) => <option key={r} value={r}>{label(r)}: {ROLE_HINT[r].toLowerCase()}</option>)}
              </Select>
            </div>
            <Button type="submit" loading={busy} data-testid="send-invite"><UserPlus /> Invite</Button>
          </form>
          <p className="text-xs text-muted-foreground">Clients who only need to review a set of images do not need an account: send them a review link from Approvals instead.</p>
          {devLink && (
            <div className="flex items-center gap-2 rounded-md bg-muted p-2 text-xs">
              <span className="text-muted-foreground">No email provider configured. Invite link:</span>
              <code className="flex-1 truncate" data-testid="dev-invite-link">{devLink}</code>
              <Button size="sm" variant="ghost" onClick={() => navigator.clipboard.writeText(devLink).then(() => toast.success("Copied"))} aria-label="Copy invite link"><Copy /></Button>
            </div>
          )}
        </Card>
      )}

      <Card className="p-0">
        <h2 className="px-6 pt-5 font-serif text-[26px] leading-tight">Members</h2>
        <ul className="divide-y divide-border" data-testid="member-list">
          {d.members.map((m) => {
            const canChange = d.can_manage && m.title !== "owner" && m.user_id !== ws.userId && (d.is_owner || m.title !== "administrator");
            return (
              <li key={m.user_id} className="flex flex-wrap items-center gap-3 px-6 py-3" data-testid="member-row">
                <div className="grid size-9 place-items-center rounded-full bg-muted text-sm font-medium uppercase">{(m.full_name ?? m.email ?? "?").slice(0, 1)}</div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{m.full_name ?? m.email}{m.user_id === ws.userId && <span className="text-muted-foreground"> (you)</span>}</p>
                  {m.full_name && <p className="truncate text-xs text-muted-foreground">{m.email}</p>}
                </div>
                {canChange ? (
                  <Select aria-label={`Role for ${m.email}`} value={m.title} className="w-44" data-testid="member-role"
                    onChange={(e) => act("/api/agency/members", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, user_id: m.user_id, title: e.target.value }) }, "Role updated")}>
                    {assignable.map((r) => <option key={r} value={r}>{label(r)}</option>)}
                  </Select>
                ) : (
                  <Badge tone={m.title === "owner" ? "accent" : "default"} data-testid="member-role-badge">{label(m.title)}</Badge>
                )}
                {canChange && (
                  <Button size="icon" variant="ghost" aria-label={`Remove ${m.email}`}
                    onClick={() => confirm(`Remove ${m.email} from the workspace?`) && act(`/api/agency/members?workspace_id=${ws.id}&user_id=${m.user_id}`, { method: "DELETE" }, "Member removed")}>
                    <Trash2 />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </Card>

      {d.can_manage && (
        <Card className="p-0">
          <h2 className="px-6 pt-5 font-serif text-[26px] leading-tight">Pending invites</h2>
          {d.invites.length === 0 ? (
            <div className="p-6"><EmptyState title="No pending invites" icon={<Mail />} /></div>
          ) : (
            <ul className="divide-y divide-border" data-testid="invite-list">
              {d.invites.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-3 px-6 py-3 text-sm">
                  <Mail className="size-4 text-muted-foreground" />
                  <span className="flex-1 truncate">{i.email}</span>
                  <Badge>{label(i.title)}</Badge>
                  <span className="text-xs text-muted-foreground">expires {formatDate(i.expires_at)}</span>
                  <Button size="sm" variant="ghost" onClick={() => act(`/api/agency/members?workspace_id=${ws.id}&invite_id=${i.id}`, { method: "DELETE" }, "Invite revoked")}>Revoke</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <Card className="p-6" data-testid="roles-table">
        <h2 className="font-serif text-[26px] leading-tight">What each role can do</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Every role sits on one of three permission levels the database enforces: owner, editor and viewer. Reviewers and clients are review-only: they can look, comment and decide, and change nothing else. People reviewing by link need no account and see only the images on that link.</p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th className="py-2 pr-3 font-normal">Can</th>
                {d.roles.map((r) => <th key={r.id} className="px-2 py-2 text-center font-normal">{r.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {d.capabilities.map((c) => (
                <tr key={c.id} className="border-t border-border">
                  <td className="py-2 pr-3">{c.label}</td>
                  {d.roles.map((r) => (
                    <td key={r.id} className="px-2 py-2 text-center" data-testid={`cap-${c.id}-${r.id}`} data-allowed={r.capabilities.includes(c.id)}>
                      {r.capabilities.includes(c.id) ? <Check className="mx-auto size-4 text-success" aria-label="Yes" /> : <span className="text-muted-foreground" aria-label="No">–</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
