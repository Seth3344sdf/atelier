"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ImagePlus, X } from "lucide-react";
import type { SeedMeter as Meter } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Card, ErrorState, Input, Label, Skeleton, Spinner, Textarea } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch } from "@/lib/utils";
import { useWorkspace, canEdit } from "@/components/shell/workspace-context";
import { Dropzone, uploadFiles } from "@/components/library/upload-dialog";
import { AssetPicker, type PickedAsset } from "@/components/studio/asset-picker";
import { ColorsEditor, FontsEditor, ListEditor, type KitColor, type KitFont } from "@/components/brand/kit-editors";
import { SeedMeter } from "@/components/onboarding/seed-meter";
import { BrandRules } from "@/components/agency/brand-rules";
import { KitFiles } from "@/components/agency/kit-files";
import { PastCampaigns } from "@/components/agency/past-campaigns";

interface KitResponse {
  kit: {
    brand_name: string | null; website_url: string | null; industry: string | null; logo_asset_id: string | null;
    colors: KitColor[]; fonts: KitFont[]; voice_notes: string | null; do_list: string[]; dont_list: string[]; never_example_asset_ids: string[];
  } | null;
  logo_url: string | null;
  never_examples: { id: string; thumb_url: string }[];
  seed: Meter;
}

interface Draft {
  brand_name: string; website_url: string; industry: string; voice_notes: string;
  colors: KitColor[]; fonts: KitFont[]; do_list: string[]; dont_list: string[];
  never: { id: string; thumb_url: string }[];
}

function toDraft(d: KitResponse): Draft {
  const k = d.kit;
  return {
    brand_name: k?.brand_name ?? "", website_url: k?.website_url ?? "", industry: k?.industry ?? "", voice_notes: k?.voice_notes ?? "",
    colors: k?.colors ?? [], fonts: k?.fonts ?? [], do_list: k?.do_list ?? [], dont_list: k?.dont_list ?? [], never: d.never_examples,
  };
}

export function BrandTab() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const editable = canEdit(ws);
  const key = ["brand-kit", ws.id];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<KitResponse>(`/api/brand-kit?workspace_id=${ws.id}`) });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [logoBusy, setLogoBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    if (q.data && !draft) setDraft(toDraft(q.data));
  }, [q.data, draft]);
  // Rejected examples added under "More brand material" become never-examples on the server straight away:
  // bring any the form has not seen yet into the unsaved draft, so "Save brand kit" does not drop them.
  const seenNever = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!q.data) return;
    const server = q.data.never_examples;
    if (seenNever.current === null) {
      seenNever.current = new Set(server.map((n) => n.id));
      return;
    }
    const fresh = server.filter((n) => !seenNever.current!.has(n.id));
    for (const n of server) seenNever.current.add(n.id);
    if (fresh.length) setDraft((d) => (d ? { ...d, never: [...d.never, ...fresh.filter((n) => !d.never.some((x) => x.id === n.id))] } : d));
  }, [q.data]);

  if (q.isLoading || (q.data && !draft)) return <Skeleton className="h-96" />;
  if (q.error || !q.data || !draft) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft({ ...draft, [k]: v });

  async function save() {
    if (!draft) return;
    setSaving(true);
    try {
      await apiFetch("/api/brand-kit", {
        method: "PATCH",
        body: JSON.stringify({
          workspace_id: ws.id,
          brand_name: draft.brand_name.trim() || undefined,
          website_url: draft.website_url.trim(),
          industry: draft.industry.trim(),
          voice_notes: draft.voice_notes,
          colors: draft.colors,
          fonts: draft.fonts.filter((f) => f.family.trim()),
          do_list: draft.do_list,
          dont_list: draft.dont_list,
          never_example_asset_ids: draft.never.map((n) => n.id),
        }),
      });
      toast.success("Brand kit saved. Your taste profile will refresh.");
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  }

  async function uploadLogo(files: File[]) {
    const f = files[0];
    if (!f) return;
    setLogoBusy(true);
    try {
      const [r] = await uploadFiles({ workspaceId: ws.id, files: [f], kind: "logo", allowTraining: false });
      if (!r?.id) throw new Error(r?.error ?? "Upload failed");
      await apiFetch("/api/brand-kit", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, logo_asset_id: r.id }) });
      toast.success("Logo updated");
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      toast.error(e);
    } finally {
      setLogoBusy(false);
    }
  }

  const pickNever = (picked: PickedAsset[]) => set("never", picked.map((p) => ({ id: p.id, thumb_url: p.thumb_url })));

  return (
    <div className="grid gap-6" data-testid="brand-tab">
      {!editable && <p className="rounded-md bg-muted p-3 text-sm">You have view access. Ask an editor to change the brand kit.</p>}
      <div className="grid gap-6 md:grid-cols-[1fr_280px]">
        <Card className="grid gap-4 p-6">
          <h2 className="font-serif text-[26px] leading-tight">Basics</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="kit-brand">Brand name</Label>
              <Input id="kit-brand" value={draft.brand_name} maxLength={80} disabled={!editable} onChange={(e) => set("brand_name", e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kit-site">Website</Label>
              <Input id="kit-site" type="url" placeholder="https://" value={draft.website_url} maxLength={300} disabled={!editable} onChange={(e) => set("website_url", e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="kit-industry">Industry</Label>
              <Input id="kit-industry" value={draft.industry} maxLength={80} disabled={!editable} onChange={(e) => set("industry", e.target.value)} />
            </div>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="kit-voice">Voice</Label>
            <Textarea id="kit-voice" rows={3} value={draft.voice_notes} maxLength={2000} disabled={!editable} placeholder="Warm, plain-spoken, a little dry…" onChange={(e) => set("voice_notes", e.target.value)} />
          </div>
        </Card>
        <Card className="grid content-start gap-3 p-6">
          <h2 className="font-serif text-[26px] leading-tight">Logo</h2>
          {q.data.logo_url ? (
            <div className="grid h-32 place-items-center rounded-md border bg-[repeating-conic-gradient(#f3f1ee_0_25%,#fff_0_50%)] bg-[length:16px_16px] p-3">
              <img src={q.data.logo_url} alt="Brand logo" className="max-h-full max-w-full object-contain" data-testid="kit-logo" />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No logo yet. It&apos;s used for overlays on exports.</p>
          )}
          {editable && (logoBusy ? <Spinner /> : <Dropzone onFiles={uploadLogo} accept="image/png,image/jpeg,image/webp" label={q.data.logo_url ? "Replace logo" : "Upload logo"} testId="kit-logo-upload" />)}
        </Card>
      </div>

      <Card className="grid gap-4 p-6">
        <h2 className="font-serif text-[26px] leading-tight">Colours</h2>
        <ColorsEditor value={draft.colors} onChange={(c) => editable && set("colors", c)} />
      </Card>
      <Card className="grid gap-4 p-6">
        <h2 className="font-serif text-[26px] leading-tight">Fonts</h2>
        <FontsEditor value={draft.fonts} onChange={(f) => editable && set("fonts", f)} />
      </Card>
      <div className="grid gap-6 md:grid-cols-2">
        <Card className="grid content-start gap-3 p-6">
          <h2 className="font-serif text-[26px] leading-tight">Always</h2>
          <ListEditor value={draft.do_list} onChange={(v) => editable && set("do_list", v)} placeholder="e.g. natural light, hands in frame" testId="do-list" />
        </Card>
        <Card className="grid content-start gap-3 p-6">
          <h2 className="font-serif text-[26px] leading-tight">Never</h2>
          <ListEditor value={draft.dont_list} onChange={(v) => editable && set("dont_list", v)} placeholder="e.g. neon, stock-photo smiles" testId="dont-list" />
        </Card>
      </div>

      <Card className="grid gap-3 p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-serif text-[26px] leading-tight">Never-examples</h2>
            <p className="text-sm text-muted-foreground">Images that are not your brand. The taste profile learns to steer away from them.</p>
          </div>
          {editable && (
            <Button variant="outline" size="sm" onClick={() => setPicking(true)} data-testid="pick-never">
              <ImagePlus /> Choose from library
            </Button>
          )}
        </div>
        {draft.never.length === 0 ? (
          <p className="text-sm text-muted-foreground">None yet.</p>
        ) : (
          <div className="flex flex-wrap gap-2" data-testid="never-list">
            {draft.never.map((n) => (
              <div key={n.id} className="relative size-20 overflow-hidden rounded-md border">
                <img src={n.thumb_url} alt="" className="size-full object-cover" />
                {editable && (
                  <button type="button" aria-label="Remove never-example" className="absolute right-1 top-1 rounded bg-black/60 p-0.5 text-paper"
                    onClick={() => set("never", draft.never.filter((x) => x.id !== n.id))}>
                    <X className="size-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="grid gap-3 p-6">
        <div className="flex items-center justify-between">
          <h2 className="font-serif text-[26px] leading-tight">Taste readiness</h2>
          <Link href={`/w/${ws.slug}/taste`} className="text-sm underline">Open taste profile</Link>
        </div>
        <SeedMeter meter={q.data.seed} compact />
      </Card>

      {editable && (
        <div className="sticky bottom-4 flex justify-end">
          <Button onClick={save} loading={saving} data-testid="save-kit" className="shadow-lg">Save brand kit</Button>
        </div>
      )}

      <BrandRules />
      <KitFiles />
      <Card className="p-6"><PastCampaigns compact /></Card>

      <AssetPicker
        open={picking}
        onOpenChange={setPicking}
        multiple
        max={20}
        title="Choose never-examples"
        initial={draft.never.map((n) => ({ id: n.id, thumb_url: n.thumb_url, url: n.thumb_url, width: null, height: null, caption: null }))}
        onPick={pickNever}
      />
    </div>
  );
}
