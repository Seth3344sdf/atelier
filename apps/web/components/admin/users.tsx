"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Input, PageHeader, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";

interface AdminUser { id: string; email: string | null; full_name: string | null; is_admin: boolean; suspended_at: string | null; strikes: number; workspaces: string[]; created_at: string }

export function AdminUsers() {
  const qc = useQueryClient();
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setQ(input.trim()), 300);
    return () => clearTimeout(t);
  }, [input]);
  const users = useQuery({ queryKey: ["admin-users", q], queryFn: () => apiFetch<{ users: AdminUser[] }>(`/api/admin/users?q=${encodeURIComponent(q)}`) });

  async function toggle(u: AdminUser) {
    const suspend = !u.suspended_at;
    const reason = suspend ? prompt(`Suspend ${u.email}? Their extension tokens are revoked and they can't sign in. Reason:`) : "";
    if (suspend && !reason) return;
    try {
      await apiFetch(`/api/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ suspended: suspend, reason: reason || undefined }) });
      toast.success(suspend ? "User suspended" : "User reinstated");
      void qc.invalidateQueries({ queryKey: ["admin-users"] });
    } catch (e) {
      toast.error(e);
    }
  }

  return (
    <div className="grid gap-6">
      <PageHeader title="Users" description="Search by email or name. Suspension blocks sign-in, the API and the extension." />
      <Input placeholder="Search users…" value={input} onChange={(e) => setInput(e.target.value)} className="max-w-sm" aria-label="Search users" />
      {users.isLoading ? <Skeleton className="h-64" /> : users.error || !users.data ? <ErrorState error={users.error} onRetry={() => users.refetch()} /> :
        users.data.users.length === 0 ? <EmptyState icon={<Users />} title="No users match" /> : (
          <Card className="p-0">
            <ul className="divide-y" data-testid="user-list">
              {users.data.users.map((u) => (
                <li key={u.id} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate">{u.email} {u.is_admin && <Badge tone="accent">admin</Badge>}</p>
                    <p className="truncate text-xs text-muted-foreground">Joined {formatDate(u.created_at)} · {u.workspaces.join(", ") || "no workspaces"}</p>
                  </div>
                  <Badge tone={u.strikes >= 3 ? "danger" : u.strikes > 0 ? "warning" : "default"}>{u.strikes} strike{u.strikes === 1 ? "" : "s"}</Badge>
                  {u.suspended_at && <Badge tone="danger">suspended {formatDate(u.suspended_at)}</Badge>}
                  {!u.is_admin && (
                    <Button size="sm" variant={u.suspended_at ? "outline" : "ghost"} onClick={() => toggle(u)} data-testid="toggle-suspend">
                      {u.suspended_at ? "Reinstate" : "Suspend"}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
    </div>
  );
}
