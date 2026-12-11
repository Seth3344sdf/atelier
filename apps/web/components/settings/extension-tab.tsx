"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Chrome, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Skeleton } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";

interface Token { id: string; label: string | null; scopes: string[]; created_at: string; last_used_at: string | null; revoked_at: string | null }

export function ExtensionTab() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["ext-tokens"], queryFn: () => apiFetch<{ tokens: Token[] }>("/api/extension/tokens") });

  async function revoke(id: string) {
    if (!confirm("Revoke this token? The extension using it will need to reconnect.")) return;
    try {
      await apiFetch(`/api/extension/tokens/${id}`, { method: "DELETE" });
      toast.success("Token revoked");
      void qc.invalidateQueries({ queryKey: ["ext-tokens"] });
    } catch (e) {
      toast.error(e);
    }
  }

  return (
    <div className="grid gap-6">
      <Card className="grid gap-3 p-6">
        <div className="flex items-center gap-3">
          <Chrome className="size-6" />
          <h2 className="font-serif text-[26px] leading-tight">Atelier for Chrome</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          Right-click any image (or Alt-click it) to save it to your library, one at a time. Saved web images stay private to your workspace and are
          only used as references — never to train a model.
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-sm">
          <li>Build it with <code>pnpm --filter @atelier/extension build</code> (or install from the Chrome Web Store once published).</li>
          <li>Open <code>chrome://extensions</code>, turn on Developer mode, and load <code>apps/extension/dist</code>.</li>
          <li>Click the extension icon and choose <em>Connect</em>, or connect below.</li>
        </ol>
        <div>
          <Button asChild variant="outline"><Link href="/extension/connect">Connect the extension</Link></Button>
        </div>
      </Card>

      <Card className="p-0">
        <h2 className="px-6 pt-5 font-serif text-[26px] leading-tight">Your extension tokens</h2>
        <p className="px-6 text-sm text-muted-foreground">Tokens are personal and work in every workspace you belong to.</p>
        {q.isLoading ? (
          <div className="p-6"><Skeleton className="h-24" /></div>
        ) : q.error || !q.data ? (
          <div className="p-6"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>
        ) : q.data.tokens.length === 0 ? (
          <div className="p-6"><EmptyState title="No tokens yet" description="Connect the extension to create one." icon={<KeyRound />} /></div>
        ) : (
          <ul className="mt-3 divide-y" data-testid="token-list">
            {q.data.tokens.map((t) => (
              <li key={t.id} className="flex items-center gap-3 px-6 py-3 text-sm">
                <KeyRound className="size-4 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate">{t.label ?? "Extension"}</p>
                  <p className="text-xs text-muted-foreground">
                    Created {formatDate(t.created_at)} · {t.last_used_at ? `last used ${formatDate(t.last_used_at)}` : "never used"}
                  </p>
                </div>
                {t.revoked_at ? <Badge tone="danger">Revoked</Badge> : (
                  <Button size="sm" variant="ghost" onClick={() => revoke(t.id)} data-testid="revoke-token">Revoke</Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
