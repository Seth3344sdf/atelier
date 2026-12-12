"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Chrome, Clock, Sparkles } from "lucide-react";
import type { SeedMeter as Meter, TastePaletteEntry } from "@atelier/shared";
import { contrastText } from "@atelier/shared";
import { Button } from "@/components/ui/button";
import { Card, ErrorState, Input, Label, Progress, Select, Skeleton, Spinner, Textarea } from "@/components/ui/primitives";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { Wordmark } from "@/components/ui/wordmark";
import { useWorkspace } from "@/components/shell/workspace-context";
import { Dropzone, uploadFiles, type UploadKind } from "@/components/library/upload-dialog";
import { ImportMenu } from "@/components/library/import-menu";
import { ColorsEditor, FontsEditor, ListEditor, type KitColor, type KitFont } from "@/components/brand/kit-editors";
import { GenerationGrid, useGeneration } from "@/components/studio/generation-grid";
import { SeedMeter } from "./seed-meter";

interface Status {
  workspace: { id: string; slug: string; name: string; onboarding_step: number; onboarding_completed_at: string | null; credits_balance: number } | null;
  steps: { n: number; key: string; title: string }[];
  kit: {
    brand_name: string | null; website_url: string | null; industry: string | null; logo_asset_id: string | null;
    colors: KitColor[]; fonts: KitFont[]; voice_notes: string | null; do_list: string[]; dont_list: string[]; never_example_asset_ids: string[];
  } | null;
  logo_url: string | null;
  never_examples: { id: string; thumb_url: string }[];
  seed: Meter;
  suggested_colors: string[];
  processing: { pending: number; total: number };
  taste_building: boolean;
  taste: { id: string; version: number; palette: TastePaletteEntry[]; mood: { term: string; weight: number }[]; style_brief: string; created_at: string } | null;
  starter_generation_id: string | null;
}

const STEP_TITLES = ["Your brand", "Inspiration", "Past work", "Product & logo", "Colours & fonts", "Never do this", "Build your taste"];
const STEP_SEED_KEY = [undefined, "inspiration", "pastWork", "productPhotos", "colors", "neverExamples", undefined];
const INDUSTRIES = ["Beauty & skincare", "Fashion & apparel", "Food & beverage", "Home & interiors", "Health & wellness", "Tech & gadgets", "Outdoor & sport", "Jewellery & accessories", "Pets", "Kids & family", "Other"];

export function OnboardingWizard({ initialStep }: { initialStep: number }) {
  const ws = useWorkspace();
  const qc = useQueryClient();
  const [step, setStep] = useState(Math.min(7, Math.max(1, initialStep)));
  const startedAt = useRef(Date.now());
  const status = useQuery({
    queryKey: ["onboarding", ws.id],
    queryFn: () => apiFetch<Status>(`/api/onboarding?workspace_id=${ws.id}`),
    refetchInterval: (q) => (q.state.data && (q.state.data.processing.pending > 0 || q.state.data.taste_building) ? 1500 : step === 7 ? 2000 : 5000),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["onboarding", ws.id] });

  async function go(n: number) {
    setStep(n);
    window.scrollTo({ top: 0 });
    try {
      await apiFetch("/api/onboarding", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, step: n }) });
    } catch {
      // resumability is best-effort; the wizard still works
    }
  }

  if (status.error) return <main className="mx-auto max-w-2xl p-10"><ErrorState error={status.error} onRetry={() => status.refetch()} /></main>;
  const s = status.data;

  return (
    <div className="min-h-screen bg-background">
      <header className="flex items-center justify-between border-b border-border bg-background px-6 py-4">
        <Wordmark />
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Clock className="size-3.5" /> About 5 minutes · step {step} of 7</span>
        <Link href={`/w/${ws.slug}`} className="text-sm text-muted-foreground underline">Skip setup</Link>
      </header>
      <div className="mx-auto grid max-w-6xl gap-8 px-6 py-8 lg:grid-cols-[240px_1fr]">
        <aside className="hidden lg:block">
          <ol className="mb-8 grid gap-1 text-sm" aria-label="Setup steps">
            {STEP_TITLES.map((t, i) => (
              <li key={t}>
                <button type="button" onClick={() => go(i + 1)} className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left", step === i + 1 ? "bg-white font-medium shadow-soft" : "text-muted-foreground hover:bg-white/60")}>
                  <span className={cn("flex size-5 items-center justify-center rounded-full border text-xs", step > i + 1 && "border-success bg-success text-white")}>
                    {step > i + 1 ? <Check className="size-3" /> : i + 1}
                  </span>
                  {t}
                </button>
              </li>
            ))}
          </ol>
          {s ? <SeedMeter meter={s.seed} highlight={STEP_SEED_KEY[step - 1]} /> : <Skeleton className="h-40" />}
        </aside>
        <main>
          {!s ? (
            <Card className="grid gap-4 p-8"><Skeleton className="h-8 w-1/2" /><Skeleton className="h-40" /></Card>
          ) : (
            <Card className="p-6 md:p-8">
              {step === 1 && <BasicsStep s={s} onNext={() => { void refresh(); void go(2); }} />}
              {step === 2 && (
                <UploadStep step={2} s={s} kind="inspiration" seedKey="inspiration" title="Inspiration you love" onRefresh={refresh}
                  blurb="Images that capture the look you want — saved from the web or your mood boards. They stay private to your workspace and are only used as temporary references, never for training."
                  extra={<InspirationSources />} />
              )}
              {step === 3 && (
                <UploadStep step={3} s={s} kind="past_work" seedKey="pastWork" title="Your past posts and ads" onRefresh={refresh} ownable
                  blurb="Your own best-performing creative. These teach Atelier what “on-brand” means for you and weigh double in your taste profile." />
              )}
              {step === 4 && <ProductStep s={s} onRefresh={refresh} />}
              {step === 5 && <KitStep s={s} onSaved={refresh} go={go} />}
              {step === 6 && <NeverStep s={s} onSaved={refresh} go={go} />}
              {step === 7 && <BuildStep s={s} startedAt={startedAt.current} />}
              {step < 7 && step > 1 && step !== 5 && step !== 6 && (
                <StepNav onBack={() => go(step - 1)} onNext={() => go(step + 1)} />
              )}
            </Card>
          )}
          {s && <div className="mt-4 lg:hidden"><SeedMeter meter={s.seed} compact /></div>}
        </main>
      </div>
    </div>
  );

}

function StepNav({ onBack, onNext, nextLabel = "Continue", loading }: { onBack?: () => void; onNext: () => void; nextLabel?: string; loading?: boolean }) {
  return (
    <div className="mt-8 flex justify-between border-t pt-4">
      {onBack ? <Button variant="ghost" onClick={onBack}><ArrowLeft /> Back</Button> : <span />}
      <Button onClick={onNext} loading={loading} data-testid="onboarding-next">{nextLabel} <ArrowRight /></Button>
    </div>
  );
}

function BasicsStep({ s, onNext }: { s: Status; onNext: () => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState(s.kit?.brand_name ?? (ws.name.endsWith("'s workspace") ? "" : ws.name));
  const [website, setWebsite] = useState(s.kit?.website_url ?? "");
  const [industry, setIndustry] = useState(s.kit?.industry ?? "");
  const [voice, setVoice] = useState(s.kit?.voice_notes ?? "");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!name.trim()) return toast.error("Add your brand name");
    const url = website.trim() && !/^https?:\/\//.test(website.trim()) ? `https://${website.trim()}` : website.trim();
    setBusy(true);
    try {
      await apiFetch("/api/brand-kit", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, brand_name: name.trim(), website_url: url, industry, voice_notes: voice }) });
      await apiFetch(`/api/workspaces/${ws.id}`, { method: "PATCH", body: JSON.stringify({ name: name.trim() }) });
      onNext();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <StepHeader n={1} title="Tell us about your brand" blurb="Five questions, then a few uploads. At the end you'll get a taste profile and your first pack of 8 on-brand ads." />
      <p className="mb-6 max-w-lg border-l border-border pl-4 text-sm leading-relaxed text-muted-foreground" data-testid="onboarding-quiz-offer">
        Want to start with your own eye? The 60-second taste quiz gives you a personal taste profile, kept separate from the brand&apos;s.{" "}
        <a href="/quiz?from=onboarding" className="text-ink underline decoration-ink/30 underline-offset-4 hover:decoration-ink">Take the quiz first</a>
      </p>
      <div className="grid max-w-lg gap-4">
        <div className="grid gap-1.5"><Label htmlFor="brand">Brand name</Label><Input id="brand" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required autoFocus /></div>
        <div className="grid gap-1.5"><Label htmlFor="site">Website <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="site" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="yourbrand.com" maxLength={300} /></div>
        <div className="grid gap-1.5">
          <Label htmlFor="industry">Industry</Label>
          <Select id="industry" value={industry} onChange={(e) => setIndustry(e.target.value)}>
            <option value="">Choose…</option>
            {INDUSTRIES.map((i) => <option key={i}>{i}</option>)}
          </Select>
        </div>
        <div className="grid gap-1.5"><Label htmlFor="voice">How should your ads feel? <span className="font-normal text-muted-foreground">(optional)</span></Label><Textarea id="voice" value={voice} onChange={(e) => setVoice(e.target.value)} placeholder="e.g. warm, sun-faded, confident but never loud" maxLength={2000} /></div>
      </div>
      <div className="mt-8 flex justify-end border-t pt-4"><Button type="submit" loading={busy} data-testid="onboarding-next">Continue <ArrowRight /></Button></div>
    </form>
  );
}

function UploadStep({ step, s, kind, seedKey, title, blurb, extra, ownable, onRefresh }: { step: number; s: Status; kind: UploadKind; seedKey: Meter["items"][number]["key"]; title: string; blurb: string; extra?: React.ReactNode; ownable?: boolean; onRefresh: () => void }) {
  const item = s.seed.items.find((i) => i.key === seedKey)!;
  return (
    <div>
      <StepHeader n={step} title={title} blurb={blurb} />
      <SeedTarget have={item.have} need={item.need} />
      <Uploader kind={kind} ownable={ownable} onDone={onRefresh} testId={`upload-${kind}`} />
      {extra}
      <ProcessingNote s={s} />
    </div>
  );
}

function ProductStep({ s, onRefresh }: { s: Status; onRefresh: () => void }) {
  const item = s.seed.items.find((i) => i.key === "productPhotos")!;
  return (
    <div>
      <StepHeader n={4} title="Product photos and logo" blurb="Clean shots of what you sell, plus your logo. Generations put your product in new scenes; the logo can be overlaid on exports." />
      <SeedTarget have={item.have} need={item.need} />
      <Uploader kind="product" ownable onDone={onRefresh} testId="upload-product" />
      <div className="mt-6 grid gap-3 rounded-lg border p-4 md:grid-cols-[120px_1fr] md:items-center">
        <div className="flex size-28 items-center justify-center rounded-md border bg-[repeating-conic-gradient(#f3f3f3_0_25%,#fff_0_50%)] bg-[length:16px_16px]">
          {s.logo_url ? <img src={s.logo_url} alt="Your logo" className="max-h-24 max-w-24 object-contain" data-testid="logo-preview" /> : <span className="text-xs text-muted-foreground">No logo</span>}
        </div>
        <div>
          <p className="mb-2 text-sm font-medium">Logo <span className="font-normal text-muted-foreground">— PNG with transparency works best</span></p>
          <LogoUploader onDone={onRefresh} />
        </div>
      </div>
      <ProcessingNote s={s} />
    </div>
  );
}

function LogoUploader({ onDone }: { onDone: () => void }) {
  const ws = useWorkspace();
  const [busy, setBusy] = useState(false);
  async function onFiles(files: File[]) {
    const f = files[0];
    if (!f) return;
    setBusy(true);
    try {
      const [r] = await uploadFiles({ workspaceId: ws.id, files: [f], kind: "logo", allowTraining: false });
      if (!r?.id) throw new Error(r?.error ?? "Upload failed");
      await apiFetch("/api/brand-kit", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, logo_asset_id: r.id }) });
      toast.success("Logo saved");
      onDone();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return busy ? <Spinner /> : <Dropzone onFiles={onFiles} accept="image/png,image/jpeg,image/webp" label="Drop your logo or click to choose" testId="upload-logo" />;
}

function KitStep({ s, onSaved, go }: { s: Status; onSaved: () => void; go: (n: number) => void }) {
  const ws = useWorkspace();
  const [colors, setColors] = useState<KitColor[]>(() =>
    s.kit?.colors.length ? s.kit.colors : s.suggested_colors.slice(0, 4).map((hex, i) => ({ hex, name: "", role: (["primary", "secondary", "accent", "neutral"] as const)[i] ?? "secondary" })),
  );
  const [fonts, setFonts] = useState<KitFont[]>(s.kit?.fonts.length ? s.kit.fonts : [{ family: "", role: "heading", source: "google" }]);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await apiFetch("/api/brand-kit", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, colors, fonts: fonts.filter((f) => f.family.trim()) }) });
      onSaved();
      go(6);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <StepHeader n={5} title="Brand colours and fonts" blurb={s.kit?.colors.length ? "Your saved brand colours." : s.suggested_colors.length ? "We pre-filled colours from your logo, past work and product photos. Adjust anything that's off." : "Add the colours and fonts you use."} />
      <div className="grid gap-6">
        <section><h3 className="mb-2 text-sm font-medium">Colours</h3><ColorsEditor value={colors} onChange={setColors} suggestions={s.suggested_colors} /></section>
        <section><h3 className="mb-2 text-sm font-medium">Fonts</h3><FontsEditor value={fonts} onChange={setFonts} /></section>
      </div>
      <StepNav onBack={() => go(4)} onNext={save} loading={busy} />
    </div>
  );
}

function NeverStep({ s, onSaved, go }: { s: Status; onSaved: () => void; go: (n: number) => void }) {
  const ws = useWorkspace();
  const [dont, setDont] = useState<string[]>(s.kit?.dont_list ?? []);
  const [doList, setDoList] = useState<string[]>(s.kit?.do_list ?? []);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const item = s.seed.items.find((i) => i.key === "neverExamples")!;
  async function onFiles(files: File[]) {
    if (!files.length) return;
    setUploading(true);
    try {
      const results = await uploadFiles({ workspaceId: ws.id, files: files.slice(0, 10), kind: "inspiration", allowTraining: false });
      const ids = results.map((r) => r.id).filter((x): x is string => Boolean(x));
      const merged = [...new Set([...(s.kit?.never_example_asset_ids ?? []), ...ids])].slice(0, 20);
      await apiFetch("/api/brand-kit", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, never_example_asset_ids: merged }) });
      toast.success(`${ids.length} “never” example${ids.length === 1 ? "" : "s"} added`);
      onSaved();
    } catch (e) {
      toast.error(e);
    } finally {
      setUploading(false);
    }
  }
  async function save() {
    setBusy(true);
    try {
      await apiFetch("/api/brand-kit", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, dont_list: dont, do_list: doList }) });
      onSaved();
      go(7);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <StepHeader n={6} title="What should we never do?" blurb="Three examples of creative that is not you — a competitor's look, an old style you've moved away from. They steer generations away, and are never shown as references." />
      <SeedTarget have={item.have} need={item.need} />
      {uploading ? <div className="flex h-32 items-center justify-center"><Spinner /></div> : <Dropzone onFiles={onFiles} label="Drop “never do this” examples" testId="upload-never" />}
      {s.never_examples.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {s.never_examples.map((n) => <img key={n.id} src={n.thumb_url} alt="Never example" className="size-16 rounded object-cover opacity-80 ring-2 ring-danger/50" />)}
        </div>
      )}
      <div className="mt-6 grid gap-4 md:grid-cols-2">
        <div className="grid gap-1.5"><Label>Words to avoid</Label><ListEditor value={dont} onChange={setDont} placeholder="e.g. neon, clip-art, stock smiles — press Enter" testId="dont-input" /></div>
        <div className="grid gap-1.5"><Label>Always <span className="font-normal text-muted-foreground">(optional)</span></Label><ListEditor value={doList} onChange={setDoList} placeholder="e.g. natural light, product in hand" /></div>
      </div>
      <StepNav onBack={() => go(5)} onNext={save} loading={busy} nextLabel="Build my taste" />
    </div>
  );
}

function StepHeader({ n, title, blurb }: { n: number; title: string; blurb: string }) {
  return (
    <div className="mb-6">
      <p className="text-xs font-medium uppercase tracking-wider text-accent">Step {n} of 7</p>
      <h1 className="mt-1 font-serif text-[30px] leading-tight">{title}</h1>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{blurb}</p>
    </div>
  );
}

function SeedTarget({ have, need }: { have: number; need: number }) {
  const done = have >= need;
  return (
    <div className="mb-4 flex items-center gap-3 text-sm" data-testid="seed-target">
      <Progress value={(Math.min(have, need) / need) * 100} className="max-w-xs" />
      <span className={cn("tabular-nums", done ? "text-success" : "text-muted-foreground")}>{have} / {need}{done ? " ✓" : " recommended"}</span>
    </div>
  );
}

function Uploader({ kind, ownable, onDone, testId }: { kind: UploadKind; ownable?: boolean; onDone: () => void; testId: string }) {
  const ws = useWorkspace();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [allowTraining, setAllowTraining] = useState(false);
  const [previews, setPreviews] = useState<string[]>([]);
  useEffect(() => () => previews.forEach((p) => URL.revokeObjectURL(p)), [previews]);
  async function onFiles(files: File[]) {
    if (!files.length) return;
    setProgress({ done: 0, total: files.length });
    try {
      const results = await uploadFiles({ workspaceId: ws.id, files, kind, allowTraining, onProgress: (done) => { setProgress({ done, total: files.length }); onDone(); } });
      const ok = results.filter((r) => r.id).length;
      const failed = results.filter((r) => r.error);
      setPreviews((p) => [...p, ...files.slice(0, 40).map((f) => URL.createObjectURL(f))].slice(-40));
      toast.success(`${ok} added`);
      if (failed.length) toast.error(`${failed.length} skipped: ${failed[0]!.error}`);
      onDone();
    } catch (e) {
      toast.error(e);
    } finally {
      setProgress(null);
    }
  }
  return (
    <div className="grid gap-3">
      {ownable && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={allowTraining} onChange={(e) => setAllowTraining(e.target.checked)} className="mt-1" />
          <span>We own these — they may be used to train a private model for our brand only. <span className="text-muted-foreground">(Off by default. Never shared or used for anyone else.)</span></span>
        </label>
      )}
      {progress ? (
        <div className="flex h-32 flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed text-sm">
          <Spinner /> Uploading {progress.done}/{progress.total}…
        </div>
      ) : (
        <Dropzone onFiles={onFiles} testId={testId} />
      )}
      {previews.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {previews.map((p) => <img key={p} src={p} alt="" className="size-14 rounded object-cover" />)}
        </div>
      )}
    </div>
  );
}

function InspirationSources() {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg bg-muted/50 p-3 text-sm">
      <span className="text-muted-foreground">Or:</span>
      <ImportMenu />
      <Button variant="outline" asChild><Link href="/extension/connect" target="_blank"><Chrome /> Save from the web with the extension</Link></Button>
    </div>
  );
}

function ProcessingNote({ s }: { s: Status }) {
  if (s.processing.pending === 0) return null;
  return (
    <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground" data-testid="processing-note">
      <Spinner className="size-3" /> Analysing {s.processing.pending} image{s.processing.pending === 1 ? "" : "s"} (palette, tags, embeddings)…
    </p>
  );
}

/** Step 7: wait for analysis → build taste → reveal → starter pack of 8. */
function BuildStep({ s, startedAt }: { s: Status; startedAt: number }) {
  const ws = useWorkspace();
  const router = useRouter();
  const qc = useQueryClient();
  const [baseVersion, setBaseVersion] = useState<number | null>(null);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [genId, setGenId] = useState<string | null>(s.starter_generation_id);
  const starting = useRef(false);
  const requesting = useRef(false);
  const gen = useGeneration(genId);

  const analysing = s.processing.pending > 0;
  // the forced build is done once a newer version exists and no rebuild is queued or running
  const fresh = Boolean(s.taste && baseVersion !== null && s.taste.version > baseVersion && !s.taste_building);
  const tasteReady = Boolean(fresh || (s.starter_generation_id && s.taste));

  // 1. once analysis is done, request a forced taste build (includes the brand kit you just entered)
  useEffect(() => {
    if (analysing || baseVersion !== null || requesting.current || s.starter_generation_id) return;
    requesting.current = true;
    const before = s.taste?.version ?? 0;
    apiFetch("/api/onboarding", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: "build_taste" }) })
      .then(() => setBaseVersion(before))
      .catch((e: unknown) => setBuildError(e instanceof Error ? e.message : "Could not start the build"))
      .finally(() => { requesting.current = false; void qc.invalidateQueries({ queryKey: ["onboarding", ws.id] }); });
  }, [analysing, baseVersion, s.starter_generation_id, s.taste?.version, ws.id, qc]);

  // detect a build that finished without producing a profile (e.g. no analysable images)
  useEffect(() => {
    if (baseVersion === null || fresh || s.taste_building) return;
    const t = setTimeout(() => setBuildError("We couldn't build a taste profile yet — add a few more images and try again."), 8000);
    return () => clearTimeout(t);
  }, [baseVersion, fresh, s.taste_building]);

  // 2. reveal, then start the starter pack (credits granted, once)
  useEffect(() => {
    if (!tasteReady || genId || starting.current) return;
    starting.current = true;
    const t = setTimeout(() => {
      apiFetch<{ generation_id: string }>("/api/onboarding", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: "starter_pack" }) })
        .then((r) => setGenId(r.generation_id))
        .catch((e: unknown) => { toast.error(e); starting.current = false; });
    }, 1200);
    return () => clearTimeout(t);
  }, [tasteReady, genId, ws.id]);

  async function finish() {
    await apiFetch("/api/onboarding", { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, complete: true }) }).catch(() => undefined);
    router.push(`/w/${ws.slug}`);
  }

  const done = gen.data?.status === "done";
  const minutes = ((Date.now() - startedAt) / 60000).toFixed(1);

  return (
    <div data-testid="build-step">
      <StepHeader n={7} title={done ? "Your first ad pack is ready" : tasteReady ? "Here's your taste" : "Building your taste…"} blurb={tasteReady ? "This is what Atelier now knows about your look. You can edit any of it later on the Taste page." : "We're reading every image you added — colour, light, composition, mood — and writing a style brief for your brand."} />
      {buildError && !tasteReady && (
        <ErrorState title="Taste build needs more images" error={buildError} onRetry={() => { setBuildError(null); setBaseVersion(null); }} />
      )}
      {!tasteReady && !buildError && (
        <div className="grid gap-3 rounded-lg border p-6" data-testid="build-progress">
          <Phase done={!analysing} active={analysing} label={analysing ? `Analysing images (${s.processing.total - s.processing.pending}/${s.processing.total})` : "Images analysed"} />
          <Phase done={false} active={!analysing} label="Aggregating palette, mood and composition" />
          <Phase done={false} active={false} label="Writing your style brief" />
          {analysing && <Progress value={((s.processing.total - s.processing.pending) / Math.max(1, s.processing.total)) * 100} />}
        </div>
      )}
      {tasteReady && s.taste && (
        <div className="grid gap-6" data-testid="taste-reveal">
          <div className="flex h-20 overflow-hidden rounded-lg" data-testid="taste-palette">
            {s.taste.palette.map((p) => (
              <div key={p.hex} className="flex items-end p-2 text-xs font-mono" style={{ background: p.hex, color: contrastText(p.hex), flexGrow: Math.max(0.05, p.weight) }}>{p.hex}</div>
            ))}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {s.taste.mood.map((m) => <span key={m.term} className="rounded-sm bg-muted px-2.5 py-1 text-sm">{m.term}</span>)}
          </div>
          <blockquote className="border-l-2 border-accent pl-4 text-sm leading-relaxed" data-testid="taste-brief">{s.taste.style_brief}</blockquote>
          <section>
            <h2 className="mb-3 flex items-center gap-2 font-serif text-[22px] leading-tight"><Sparkles className="size-4 text-accent" /> Your starter pack — 8 Instagram posts</h2>
            {genId ? <GenerationGrid generationId={genId} columns={4} /> : <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="aspect-[4/5]" />)}</div>}
            {done && <p className="mt-3 text-xs text-muted-foreground">Rate them 👍 / 👎 — every rating sharpens your taste profile. Set up in {minutes} min.</p>}
          </section>
          <div className="flex justify-end border-t pt-4">
            <Button onClick={finish} disabled={!done} data-testid="onboarding-finish">Go to my workspace <ArrowRight /></Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Phase({ done, active, label }: { done: boolean; active: boolean; label: string }) {
  return (
    <div className={cn("flex items-center gap-2 text-sm", !done && !active && "text-muted-foreground")}>
      {done ? <Check className="size-4 text-success" /> : active ? <Spinner className="size-4" /> : <span className="size-4 rounded-full border" />}
      {label}
    </div>
  );
}
