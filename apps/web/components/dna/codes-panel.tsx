"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label, Select } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";

interface Code {
  id: string; track_id: string; track_name: string; label: string; code_hint: string;
  expires_at: string | null; revoked_at: string | null; created_at: string; redemptions: number;
}

const status = (c: Code) => (c.revoked_at ? "Revoked" : c.expires_at && new Date(c.expires_at) < new Date() ? "Expired" : c.expires_at ? `Until ${new Date(c.expires_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : "No expiry");

/** Taste codes: share a profile's rules with permission, and apply someone else's. */
export function CodesPanel({ workspaceId, tracks, initial, suggestedLabel }: { workspaceId: string; tracks: { id: string; name: string; kind: string }[]; initial: Code[]; suggestedLabel: string }) {
  const router = useRouter();
  const [codes, setCodes] = useState(initial);
  const [trackId, setTrackId] = useState(tracks[0]?.id ?? "");
  const [label, setLabel] = useState(suggestedLabel.slice(0, 60));
  const [expires, setExpires] = useState("30");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [removeCopies, setRemoveCopies] = useState(true);
  const [redeem, setRedeem] = useState("");
  const [redeemed, setRedeemed] = useState<{ name: string; track_id: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try {
      setCodes((await apiFetch<{ codes: Code[] }>(`/api/dna/codes?workspace_id=${workspaceId}`)).codes);
    } catch (e) {
      toast.error(e);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("create");
    setError(null);
    try {
      const out = await apiFetch<{ code: string }>("/api/dna/codes", { method: "POST", body: JSON.stringify({ workspace_id: workspaceId, track_id: trackId, label, expires_in_days: expires === "none" ? null : Number(expires), consent: true }) });
      setFresh(out.code);
      setConsent(false);
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the code");
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (id: string) => {
    setBusy(id);
    try {
      const out = await apiFetch<{ removed_copies: number }>(`/api/dna/codes/${id}?workspace_id=${workspaceId}${removeCopies ? "&remove_copies=1" : ""}`, { method: "DELETE" });
      toast.success(out.removed_copies ? `Revoked. ${out.removed_copies} ${out.removed_copies === 1 ? "copy" : "copies"} removed.` : "Revoked");
      setRevoking(null);
      await reload();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  };

  const apply = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("redeem");
    setRedeemed(null);
    try {
      const out = await apiFetch<{ name: string; track_id: string }>("/api/dna/codes/redeem", { method: "POST", body: JSON.stringify({ workspace_id: workspaceId, code: redeem }) });
      setRedeemed(out);
      setRedeem("");
      router.refresh();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="mt-16" aria-labelledby="codes" data-testid="dna-codes">
      <h2 id="codes" className="font-serif text-[36px] leading-none">Taste codes</h2>
      <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-muted-foreground">
        A code lets someone copy the rules of one taste profile into their own workspace: palette, mood, lighting and composition rules, and the written brief. It never copies images, and the copy is labelled with where it came from. You can revoke a code at any time.
      </p>

      <div className="mt-8 grid gap-12 md:grid-cols-2">
        <form onSubmit={create} className="grid content-start gap-4">
          <h3 className="text-[17px] font-medium">Share one of your profiles</h3>
          {tracks.length === 0 ? <p className="text-sm text-muted-foreground">No profiles yet.</p> : (
            <>
              <div className="grid gap-1.5">
                <Label htmlFor="code-track">Profile</Label>
                <Select id="code-track" value={trackId} onChange={(e) => setTrackId(e.target.value)} data-testid="code-track">
                  {tracks.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.kind})</option>)}
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="code-label">Shown to them as “From …”</Label>
                <Input id="code-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} required data-testid="code-label" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="code-expiry">Expires</Label>
                <Select id="code-expiry" value={expires} onChange={(e) => setExpires(e.target.value)}>
                  <option value="7">In 7 days</option>
                  <option value="30">In 30 days</option>
                  <option value="90">In 90 days</option>
                  <option value="none">Never</option>
                </Select>
              </div>
              <label className="flex items-start gap-3 text-[14px] leading-relaxed">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 size-4 accent-[var(--color-ink)]" data-testid="code-consent" />
                <span>I am allowed to share this profile, and I understand that anyone with the code can copy its rules until I revoke it.</span>
              </label>
              {error && <p className="text-sm text-danger" role="alert">{error}</p>}
              <div><Button type="submit" disabled={!consent || !trackId} loading={busy === "create"} data-testid="code-create">Create a code</Button></div>
              {fresh && (
                <div className="rounded-md border border-ink/30 p-4" role="status" data-testid="code-fresh">
                  <p className="eyebrow text-muted-foreground">Copy it now: it is shown once</p>
                  <p className="mt-2 select-all font-mono text-[20px] tracking-wider" data-testid="code-value">{fresh}</p>
                  <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => void navigator.clipboard.writeText(fresh).then(() => toast.success("Code copied"), () => toast.error("Could not copy. Select the code and copy it by hand."))}>Copy</Button>
                </div>
              )}
            </>
          )}
        </form>

        <form onSubmit={apply} className="grid content-start gap-4">
          <h3 className="text-[17px] font-medium">Apply a code someone gave you</h3>
          <div className="grid gap-1.5">
            <Label htmlFor="code-redeem">Taste code</Label>
            <Input id="code-redeem" value={redeem} onChange={(e) => setRedeem(e.target.value)} placeholder="ATL-XXXX-XXXX-XXXX" maxLength={40} required autoComplete="off" className="font-mono" data-testid="code-redeem-input" />
          </div>
          <p className="text-[13px] leading-relaxed text-muted-foreground">It is added as a new profile in this workspace. Your own profiles are not changed, and you can delete the copy from the Brand page.</p>
          <div><Button type="submit" variant="outline" loading={busy === "redeem"} data-testid="code-redeem">Apply the code</Button></div>
          {redeemed && <p className="text-[14px] text-success" role="status" data-testid="code-redeemed">Added as “{redeemed.name}”. Choose it when you create, or open it on the Brand page.</p>}
        </form>
      </div>

      <h3 className="mt-12 text-[17px] font-medium">Codes from this workspace</h3>
      {codes.length === 0 ? <p className="mt-3 text-sm text-muted-foreground" data-testid="codes-empty">None yet.</p> : (
        <ul className="mt-3 divide-y divide-border border-y border-border" data-testid="codes-list">
          {codes.map((c) => (
            <li key={c.id} className="py-3 text-[14px]" data-testid="code-row">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p><span className="font-mono">…{c.code_hint}</span> <span className="ml-3">{c.track_name}</span> <span className="ml-3 text-muted-foreground">as “From {c.label}”</span></p>
                <p className="flex items-center gap-4 text-muted-foreground">
                  <span>{c.redemptions} {c.redemptions === 1 ? "copy" : "copies"} made</span>
                  <span className={c.revoked_at ? "text-danger" : undefined}>{status(c)}</span>
                  {!c.revoked_at && <button type="button" className="text-ink underline decoration-ink/30 underline-offset-4" onClick={() => setRevoking(revoking === c.id ? null : c.id)} data-testid="code-revoke">Revoke</button>}
                </p>
              </div>
              {revoking === c.id && (
                <div className="mt-3 flex flex-wrap items-center gap-4" role="alert">
                  <label className="flex items-center gap-2"><input type="checkbox" checked={removeCopies} onChange={(e) => setRemoveCopies(e.target.checked)} className="size-4 accent-[var(--color-ink)]" data-testid="code-remove-copies" /> Also delete the copies people made</label>
                  <Button variant="danger" size="sm" onClick={() => void revoke(c.id)} loading={busy === c.id} data-testid="code-revoke-confirm">Revoke the code</Button>
                  <Button variant="ghost" size="sm" onClick={() => setRevoking(null)}>Cancel</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
