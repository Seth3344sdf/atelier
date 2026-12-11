"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Copy, Sparkles, Upload } from "lucide-react";
import type { SeedMeter as Meter } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Badge, Card, EmptyState, ErrorState, Input, Label, PageHeader, Select, Skeleton, Spinner, Textarea } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, formatDate } from "@/lib/utils";
import { Dropzone, uploadFiles, type UploadKind } from "@/components/library/upload-dialog";
import { SeedMeter } from "@/components/onboarding/seed-meter";

interface Row {
  id: string; slug: string; name: string; founding_member: boolean; founding_expires_at: string | null; concierge_consent: string | null;
  owner_email: string | null; owner_is_admin: boolean; invite_pending: boolean; taste_version: number | null; starter_pack: string | null;
  credits: number; seed: Meter; created_at: string;
}

const CONSENT_TEMPLATE =
  "The founder asked us to set up their workspace and confirmed they own or have the rights to the images they sent us, for use as private references in their Atelier workspace. Images are not used to train any model unless they mark them as brand-owned and allow it.";

const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

export function Concierge() {
  const q = useQuery({ queryKey: ["admin-concierge"], queryFn: () => apiFetch<{ workspaces: Row[]; founding_slots_left: number }>("/api/admin/concierge"), refetchInterval: 5000 });
  return (
    <div className="grid gap-6">
      <PageHeader title="Concierge onboarding" description="Set up a founding brand end to end: workspace, their images (with consent), taste profile, starter pack, then hand it over." />
      <CreateForm slotsLeft={q.data?.founding_slots_left ?? null} />
      {q.isLoading ? <Skeleton className="h-64" /> : q.error || !q.data ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> :
        q.data.workspaces.length === 0 ? <EmptyState icon={<Sparkles />} title="No concierge workspaces yet" /> : (
          <div className="grid gap-4" data-testid="concierge-list">{q.data.workspaces.map((w) => <WorkspaceCard key={w.id} w={w} />)}</div>
        )}
    </div>
  );
}

function CreateForm({ slotsLeft }: { slotsLeft: number | null }) {
  const qc = useQueryClient();
  const [brand, setBrand] = useState("");
  const [email, setEmail] = useState("");
  const [slug, setSlug] = useState("");
  const [consent, setConsent] = useState(CONSENT_TEMPLATE);
  const [confirmed, setConfirmed] = useState(false);
  const [founding, setFounding] = useState(true);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiFetch("/api/admin/concierge", {
        method: "POST",
        body: JSON.stringify({ brand_name: brand, founder_email: email, slug: slug || slugify(brand), consent, consent_confirmed: confirmed, founding }),
      });
      toast.success(`${brand} created. Upload their images next.`);
      setBrand(""); setEmail(""); setSlug(""); setConfirmed(false);
      void qc.invalidateQueries({ queryKey: ["admin-concierge"] });
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={submit} className="grid gap-3" data-testid="concierge-create">
        <h2 className="font-serif text-[26px] leading-tight">New brand</h2>
        <div className="grid gap-3 md:grid-cols-3">
          <div className="grid gap-1.5"><Label htmlFor="c-brand">Brand name</Label><Input id="c-brand" required value={brand} onChange={(e) => setBrand(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="c-email">Founder email</Label><Input id="c-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <div className="grid gap-1.5"><Label htmlFor="c-slug">Workspace URL</Label><Input id="c-slug" placeholder={slugify(brand) || "brand-name"} value={slug} onChange={(e) => setSlug(e.target.value)} /></div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="c-consent">Consent on record (stored verbatim, with a timestamp)</Label>
          <Textarea id="c-consent" rows={3} value={consent} onChange={(e) => setConsent(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} data-testid="consent-confirmed" />
          The founder gave this consent (email or call), and we keep the record.
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={founding} disabled={slotsLeft === 0} onChange={(e) => setFounding(e.target.checked)} />
          Founding brand — 6 months free, then 50% off for life {slotsLeft !== null && <span className="text-muted-foreground">({slotsLeft} spots left)</span>}
        </label>
        <div><Button type="submit" loading={busy} disabled={!confirmed || !brand || !email} data-testid="create-concierge">Create workspace</Button></div>
      </form>
    </Card>
  );
}

const KINDS: { id: UploadKind; label: string }[] = [
  { id: "inspiration", label: "Inspiration" },
  { id: "past_work", label: "Past work (brand-owned)" },
  { id: "product", label: "Product photos (brand-owned)" },
  { id: "logo", label: "Logo" },
];

function WorkspaceCard({ w }: { w: Row }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<UploadKind>("inspiration");
  const [uploading, setUploading] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [devLink, setDevLink] = useState<string | null>(null);
  const handedOff = !w.owner_is_admin;
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-concierge"] });

  async function upload(files: File[]) {
    setUploading(`0 / ${files.length}`);
    try {
      const res = await uploadFiles({ workspaceId: w.id, files, kind, allowTraining: false, onProgress: (n) => setUploading(`${n} / ${files.length}`) });
      const failed = res.filter((r) => r.error);
      toast.success(`Uploaded ${res.length - failed.length} of ${files.length}${failed.length ? ` · ${failed.length} failed` : ""}`);
      if (kind === "logo") {
        const logo = res.find((r) => r.id);
        if (logo) await apiFetch("/api/brand-kit", { method: "PATCH", body: JSON.stringify({ workspace_id: w.id, logo_asset_id: logo.id }) });
      }
      void refresh();
    } catch (e) {
      toast.error(e);
    } finally {
      setUploading(null);
    }
  }

  async function post(body: Record<string, unknown>, tag: string, ok: string) {
    setBusy(tag);
    try {
      const r = await apiFetch<{ dev_invite_url?: string }>(`/api/admin/concierge/${w.id}`, { method: "POST", body: JSON.stringify(body) });
      toast.success(ok);
      if (r.dev_invite_url) setDevLink(r.dev_invite_url);
      void refresh();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="grid gap-4 p-5" data-testid="concierge-workspace">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-serif text-[22px] leading-tight">{w.name}</h3>
          <p className="text-xs text-muted-foreground">
            /{w.slug} · created {formatDate(w.created_at)} · {w.credits} credits
            {w.founding_member && w.founding_expires_at ? ` · founding until ${formatDate(w.founding_expires_at)}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {w.founding_member && <Badge tone="accent">founding</Badge>}
          <Badge tone={w.taste_version ? "success" : "default"}>{w.taste_version ? `taste v${w.taste_version}` : "no taste yet"}</Badge>
          <Badge tone={w.starter_pack === "done" ? "success" : w.starter_pack === "failed" ? "danger" : "default"} data-testid="starter-status">
            starter pack: {w.starter_pack ?? "—"}
          </Badge>
          <Badge tone={handedOff ? "success" : w.invite_pending ? "warning" : "default"}>{handedOff ? `owned by ${w.owner_email}` : w.invite_pending ? "invite sent" : "not handed over"}</Badge>
        </div>
      </div>

      <SeedMeter meter={w.seed} compact />

      {handedOff ? (
        <p className="text-sm text-muted-foreground">Handed over — the founder owns this workspace and you no longer have access to its contents.</p>
      ) : (
        <>
          <div className="grid gap-2 md:grid-cols-[220px_1fr]">
            <div className="grid min-w-0 content-start gap-1.5">
              <Label htmlFor={`kind-${w.id}`}>Upload as</Label>
              <Select id={`kind-${w.id}`} className="w-full min-w-0" value={kind} onChange={(e) => setKind(e.target.value as UploadKind)}>
                {KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
              </Select>
              <Link href={`/w/${w.slug}/library`} className="text-xs underline">Open workspace</Link>
            </div>
            {uploading ? <div className="flex items-center gap-2 text-sm"><Spinner /> Uploading {uploading}…</div> :
              <Dropzone onFiles={upload} label="Drop the brand's images (consent on record)" testId="concierge-upload" />}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Button loading={busy === "build"} onClick={() => post({ action: "build", force: w.seed.percent < 100 }, "build", "Building taste profile and starter pack…")} data-testid="concierge-build">
              <Sparkles /> Build taste + starter pack{w.seed.percent < 100 ? ` (seed ${w.seed.percent}%)` : ""}
            </Button>
            <Button variant="outline" loading={busy === "credits"} onClick={() => post({ action: "grant_credits", credits: 50, reason: "concierge" }, "credits", "Granted 50 credits")}>
              +50 credits
            </Button>
            <div className="ml-auto flex items-end gap-2">
              <Input type="email" placeholder={w.owner_email && !w.owner_is_admin ? w.owner_email : "founder@brand.com"} value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} aria-label="Founder email" className="w-56" />
              <Button variant="outline" disabled={!inviteEmail} loading={busy === "invite"} onClick={() => post({ action: "invite", email: inviteEmail }, "invite", "Invite sent")} data-testid="concierge-invite">
                <Upload className="rotate-90" /> Hand over
              </Button>
            </div>
          </div>
          {devLink && (
            <div className="flex items-center gap-2 rounded-md bg-muted p-2 text-xs">
              <span className="text-muted-foreground">No email provider configured. Invite link:</span>
              <code className="flex-1 truncate" data-testid="concierge-invite-link">{devLink}</code>
              <Button size="sm" variant="ghost" aria-label="Copy invite link" onClick={() => navigator.clipboard.writeText(devLink).then(() => toast.success("Copied"))}><Copy /></Button>
            </div>
          )}
        </>
      )}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">Consent on record</summary>
        <p className="mt-1 whitespace-pre-wrap">{w.concierge_consent}</p>
      </details>
    </Card>
  );
}
