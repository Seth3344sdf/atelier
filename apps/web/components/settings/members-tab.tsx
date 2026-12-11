"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Copy, Mail, Trash2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Input, Label, Select, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";

type Role = "owner" | "editor" | "viewer";
interface Members {
  role: Role;
  members: { user_id: string; email: string | null; full_name: string | null; role: Role; joined_at: string }[];
  invites: { id: string; email: string; role: Role; created_at: string; expires_at: string }[];
}

export function MembersTab() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const key = ["members", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<Members>(`/api/workspaces/${ws.id}/members`) });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"editor" | "viewer">("editor");
  const [busy, setBusy] = useState(false);
  const [devLink, setDevLink] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const owner = q.data.role === "owner";

  async function invite(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await apiFetch<{ dev_invite_url?: string }>(`/api/workspaces/${ws.id}/members`, { method: "POST", body: JSON.stringify({ email, role }) });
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
      {owner && (
        <Card className="grid gap-3 p-6">
          <h2 className="font-serif text-[26px] leading-tight">Invite someone</h2>
          <form onSubmit={invite} className="flex flex-wrap items-end gap-2">
            <div className="grid flex-1 gap-1.5">
              <Label htmlFor="invite-email">Email</Label>
              <Input id="invite-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@brand.com" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="invite-role">Role</Label>
              <Select id="invite-role" value={role} onChange={(e) => setRole(e.target.value as "editor" | "viewer")}>
                <option value="editor">Editor — save, generate, export</option>
                <option value="viewer">Viewer — look and comment</option>
              </Select>
            </div>
            <Button type="submit" loading={busy} data-testid="send-invite"><UserPlus /> Invite</Button>
          </form>
          {devLink && (
            <div className="flex items-center gap-2 rounded-md bg-muted p-2 text-xs">
              <span className="text-muted-foreground">No email provider configured. Invite link:</span>
              <code className="flex-1 truncate" data-testid="dev-invite-link">{devLink}</code>
              <Button size="sm" variant="ghost" onClick={() => navigator.clipboard.writeText(devLink).then(() => toast.success("Copied"))} aria-label="Copy invite link">
                <Copy />
              </Button>
            </div>
          )}
        </Card>
      )}

      <Card className="p-0">
        <h2 className="px-6 pt-5 font-serif text-[26px] leading-tight">Members</h2>
        <ul className="divide-y" data-testid="member-list">
          {q.data.members.map((m) => (
            <li key={m.user_id} className="flex items-center gap-3 px-6 py-3">
              <div className="grid size-9 place-items-center rounded-full bg-muted text-sm font-medium uppercase">
                {(m.full_name ?? m.email ?? "?").slice(0, 1)}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm">{m.full_name ?? m.email}{m.user_id === ws.userId && <span className="text-muted-foreground"> (you)</span>}</p>
                {m.full_name && <p className="truncate text-xs text-muted-foreground">{m.email}</p>}
              </div>
              {owner && m.role !== "owner" ? (
                <Select aria-label={`Role for ${m.email}`} value={m.role} className="w-28"
                  onChange={(e) => act(`/api/workspaces/${ws.id}/members`, { method: "PATCH", body: JSON.stringify({ user_id: m.user_id, role: e.target.value }) }, "Role updated")}>
                  <option value="editor">Editor</option>
                  <option value="viewer">Viewer</option>
                </Select>
              ) : (
                <Badge tone={m.role === "owner" ? "accent" : "default"}>{m.role}</Badge>
              )}
              {owner && m.role !== "owner" && (
                <Button size="icon" variant="ghost" aria-label={`Remove ${m.email}`}
                  onClick={() => confirm(`Remove ${m.email} from the workspace?`) && act(`/api/workspaces/${ws.id}/members?user_id=${m.user_id}`, { method: "DELETE" }, "Member removed")}>
                  <Trash2 />
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Card>

      {owner && (
        <Card className="p-0">
          <h2 className="px-6 pt-5 font-serif text-[26px] leading-tight">Pending invites</h2>
          {q.data.invites.length === 0 ? (
            <div className="p-6"><EmptyState title="No pending invites" icon={<Mail />} /></div>
          ) : (
            <ul className="divide-y" data-testid="invite-list">
              {q.data.invites.map((i) => (
                <li key={i.id} className="flex items-center gap-3 px-6 py-3 text-sm">
                  <Mail className="size-4 text-muted-foreground" />
                  <span className="flex-1 truncate">{i.email}</span>
                  <Badge>{i.role}</Badge>
                  <span className="text-xs text-muted-foreground">expires {formatDate(i.expires_at)}</span>
                  <Button size="sm" variant="ghost" onClick={() => act(`/api/workspaces/${ws.id}/members?invite_id=${i.id}`, { method: "DELETE" }, "Invite revoked")}>
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
