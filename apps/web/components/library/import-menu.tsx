"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import Script from "next/script";
import { useSearchParams } from "next/navigation";
import { Archive, Cloud, Droplet, Globe2, Grid3x3, Import, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, Input, Select, Spinner } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { Dropzone, type UploadKind, type UploadResult } from "./upload-dialog";

type Source = "zip" | "drive" | "dropbox" | "arena" | "openverse" | "unsplash";

const SOURCES: { id: Source; label: string; icon: typeof Archive; blurb: string }[] = [
  { id: "zip", label: "ZIP export", icon: Archive, blurb: "A ZIP you exported yourself — e.g. Cosmos Premium export, or a folder of your work." },
  { id: "drive", label: "Google Drive", icon: Cloud, blurb: "Pick files with the Google Drive Picker." },
  { id: "dropbox", label: "Dropbox", icon: Droplet, blurb: "Pick files with the Dropbox Chooser." },
  { id: "arena", label: "Are.na", icon: Grid3x3, blurb: "Import your own Are.na channels via the official API." },
  { id: "openverse", label: "Openverse (CC0)", icon: Globe2, blurb: "Search public-domain and CC0 images. Licence stored with each image." },
  { id: "unsplash", label: "Unsplash", icon: Search, blurb: "Hotlinked with attribution — never copied to our storage." },
];

function summarize(results: UploadResult[]) {
  const ok = results.filter((r) => r.id && !r.duplicate).length;
  const dup = results.filter((r) => r.duplicate).length;
  const failed = results.filter((r) => r.error).length;
  return `${ok} imported${dup ? `, ${dup} already in library` : ""}${failed ? `, ${failed} skipped` : ""}`;
}

export function ImportMenu({ boardId }: { boardId?: string }) {
  const params = useSearchParams();
  const [source, setSource] = useState<Source | null>(null);
  useEffect(() => {
    if (params.get("import") === "arena") setSource("arena");
  }, [params]);
  return (
    <>
      <Button variant="outline" onClick={() => setSource("zip")} data-testid="open-import"><Import /> Import</Button>
      <Dialog open={source !== null} onOpenChange={(o) => !o && setSource(null)}>
        {source && (
          <DialogContent title="Import images" description="Only legal routes: your own files and exports, files you pick, and openly licensed stock." wide>
            <div className="grid gap-6 md:grid-cols-[200px_1fr]">
              <nav className="flex flex-col gap-1" aria-label="Import source">
                {SOURCES.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setSource(s.id)}
                    className={cn("flex items-center gap-2 rounded-md px-3 py-2 text-left text-sm", source === s.id ? "bg-muted font-medium" : "hover:bg-muted/60")}
                  >
                    <s.icon className="size-4" /> {s.label}
                  </button>
                ))}
              </nav>
              <div className="min-h-80">
                <p className="mb-4 text-sm text-muted-foreground">{SOURCES.find((s) => s.id === source)?.blurb}</p>
                {source === "zip" && <ZipImport boardId={boardId} onDone={() => setSource(null)} />}
                {source === "drive" && <DriveImport boardId={boardId} onDone={() => setSource(null)} />}
                {source === "dropbox" && <DropboxImport boardId={boardId} onDone={() => setSource(null)} />}
                {source === "arena" && <ArenaImport boardId={boardId} onDone={() => setSource(null)} />}
                {source === "openverse" && <StockSearch provider="openverse" boardId={boardId} />}
                {source === "unsplash" && <StockSearch provider="unsplash" boardId={boardId} />}
              </div>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function KindPicker({ kind, setKind, allowTraining, setAllowTraining }: { kind: UploadKind; setKind: (k: UploadKind) => void; allowTraining: boolean; setAllowTraining: (b: boolean) => void }) {
  return (
    <div className="mb-4 grid gap-2 text-sm">
      <label className="grid gap-1">
        These images are…
        <Select value={kind} onChange={(e) => setKind(e.target.value as UploadKind)} aria-label="Import kind">
          <option value="inspiration">Inspiration saved from elsewhere (not ours)</option>
          <option value="past_work">Our own past posts / ads</option>
          <option value="product">Our own product photos</option>
        </Select>
      </label>
      {kind !== "inspiration" && (
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={allowTraining} onChange={(e) => setAllowTraining(e.target.checked)} className="mt-1" />
          <span>We own these — allow AI training for this brand only (off by default).</span>
        </label>
      )}
    </div>
  );
}

function useInvalidate() {
  const ws = useWorkspace();
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["assets", ws.id] });
    void qc.invalidateQueries({ queryKey: ["board"] });
  };
}

function ZipImport({ boardId, onDone }: { boardId?: string; onDone: () => void }) {
  const ws = useWorkspace();
  const invalidate = useInvalidate();
  const [kind, setKind] = useState<UploadKind>("inspiration");
  const [allowTraining, setAllowTraining] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  async function onFiles(files: File[]) {
    const f = files[0];
    if (!f) return;
    setBusy(f.name);
    try {
      const fd = new FormData();
      fd.set("workspace_id", ws.id);
      fd.set("kind", kind);
      fd.set("allow_ai_training", String(allowTraining));
      if (boardId) fd.set("board_id", boardId);
      fd.set("file", f);
      const r = await apiFetch<{ results: UploadResult[] }>("/api/import/zip", { method: "POST", body: fd });
      toast.success(summarize(r.results));
      invalidate();
      onDone();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }
  return (
    <div>
      <KindPicker kind={kind} setKind={setKind} allowTraining={allowTraining} setAllowTraining={setAllowTraining} />
      {busy ? (
        <div className="flex items-center gap-2 text-sm"><Spinner /> Importing {busy}… this can take a minute for large exports.</div>
      ) : (
        <Dropzone onFiles={onFiles} accept=".zip,application/zip" label="Drop your .zip export here or click to choose" testId="zip-input" />
      )}
      <p className="mt-3 text-xs text-muted-foreground">
        We read images (and any JSON/CSV manifest with source links) inside the ZIP. We never visit Pinterest, Cosmos or any other site on your behalf.
      </p>
    </div>
  );
}

declare global {
  interface Window {
    gapi?: { load: (name: string, cb: () => void) => void };
    google?: {
      accounts: { oauth2: { initTokenClient: (cfg: { client_id: string; scope: string; callback: (r: { access_token?: string; error?: string }) => void }) => { requestAccessToken: () => void } } };
      picker: {
        PickerBuilder: new () => GooglePickerBuilder;
        ViewId: { DOCS_IMAGES: string };
        DocsView: new (id: string) => { setMimeTypes: (m: string) => unknown };
        Feature: { MULTISELECT_ENABLED: string };
        Action: { PICKED: string };
      };
    };
    Dropbox?: { choose: (opts: { success: (files: { link: string; name: string }[]) => void; cancel?: () => void; linkType: "direct"; multiselect: boolean; extensions: string[] }) => void };
  }
}
interface GooglePickerBuilder {
  addView: (v: unknown) => GooglePickerBuilder;
  enableFeature: (f: string) => GooglePickerBuilder;
  setOAuthToken: (t: string) => GooglePickerBuilder;
  setDeveloperKey: (k: string) => GooglePickerBuilder;
  setAppId: (id: string) => GooglePickerBuilder;
  setCallback: (cb: (d: { action: string; docs?: { id: string; name: string; mimeType: string }[] }) => void) => GooglePickerBuilder;
  build: () => { setVisible: (v: boolean) => void };
}

const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
const GOOGLE_API_KEY = process.env.NEXT_PUBLIC_GOOGLE_API_KEY;
const GOOGLE_APP_ID = process.env.NEXT_PUBLIC_GOOGLE_APP_ID;
const DROPBOX_KEY = process.env.NEXT_PUBLIC_DROPBOX_APP_KEY;

function NotConfigured({ what, vars }: { what: string; vars: string }) {
  return <EmptyState title={`${what} isn’t configured`} description={`Set ${vars} in .env.local to enable it. See README → Integrations.`} />;
}

function DriveImport({ boardId, onDone }: { boardId?: string; onDone: () => void }) {
  const ws = useWorkspace();
  const invalidate = useInvalidate();
  const [kind, setKind] = useState<UploadKind>("past_work");
  const [allowTraining, setAllowTraining] = useState(false);
  const [ready, setReady] = useState({ gapi: false, gis: false });
  const [busy, setBusy] = useState(false);
  if (!GOOGLE_CLIENT_ID || !GOOGLE_API_KEY) return <NotConfigured what="Google Drive" vars="NEXT_PUBLIC_GOOGLE_CLIENT_ID and NEXT_PUBLIC_GOOGLE_API_KEY" />;

  function open() {
    const g = window.google;
    if (!g || !window.gapi) return;
    window.gapi.load("picker", () => {
      const client = g.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID!,
        scope: "https://www.googleapis.com/auth/drive.file",
        callback: (tok) => {
          if (!tok.access_token) return toast.error(tok.error ?? "Google sign-in cancelled");
          const view = new g.picker.DocsView(g.picker.ViewId.DOCS_IMAGES);
          view.setMimeTypes("image/jpeg,image/png,image/webp,image/gif,image/avif");
          let b = new g.picker.PickerBuilder().addView(view).enableFeature(g.picker.Feature.MULTISELECT_ENABLED).setOAuthToken(tok.access_token).setDeveloperKey(GOOGLE_API_KEY!);
          if (GOOGLE_APP_ID) b = b.setAppId(GOOGLE_APP_ID);
          b.setCallback(async (d) => {
            if (d.action !== g.picker.Action.PICKED || !d.docs?.length) return;
            setBusy(true);
            try {
              const r = await apiFetch<{ results: UploadResult[] }>("/api/import/drive", {
                method: "POST",
                body: JSON.stringify({ workspace_id: ws.id, board_id: boardId, kind, allow_ai_training: allowTraining, access_token: tok.access_token, files: d.docs.map((x) => ({ id: x.id, name: x.name, mimeType: x.mimeType })) }),
              });
              toast.success(summarize(r.results));
              invalidate();
              onDone();
            } catch (e) {
              toast.error(e);
            } finally {
              setBusy(false);
            }
          })
            .build()
            .setVisible(true);
        },
      });
      client.requestAccessToken();
    });
  }
  return (
    <div>
      <Script src="https://apis.google.com/js/api.js" onLoad={() => setReady((r) => ({ ...r, gapi: true }))} />
      <Script src="https://accounts.google.com/gsi/client" onLoad={() => setReady((r) => ({ ...r, gis: true }))} />
      <KindPicker kind={kind} setKind={setKind} allowTraining={allowTraining} setAllowTraining={setAllowTraining} />
      <Button onClick={open} disabled={!ready.gapi || !ready.gis} loading={busy}><Cloud /> Choose from Google Drive</Button>
      <p className="mt-3 text-xs text-muted-foreground">Uses the drive.file scope: we can read only the files you pick. The access token is used once and not stored.</p>
    </div>
  );
}

function DropboxImport({ boardId, onDone }: { boardId?: string; onDone: () => void }) {
  const ws = useWorkspace();
  const invalidate = useInvalidate();
  const [kind, setKind] = useState<UploadKind>("past_work");
  const [allowTraining, setAllowTraining] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!DROPBOX_KEY) return <NotConfigured what="Dropbox" vars="NEXT_PUBLIC_DROPBOX_APP_KEY" />;
  function open() {
    window.Dropbox?.choose({
      linkType: "direct",
      multiselect: true,
      extensions: [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"],
      success: async (files) => {
        setBusy(true);
        try {
          const r = await apiFetch<{ results: UploadResult[] }>("/api/import/dropbox", {
            method: "POST",
            body: JSON.stringify({ workspace_id: ws.id, board_id: boardId, kind, allow_ai_training: allowTraining, files: files.map((f) => ({ link: f.link, name: f.name })) }),
          });
          toast.success(summarize(r.results));
          invalidate();
          onDone();
        } catch (e) {
          toast.error(e);
        } finally {
          setBusy(false);
        }
      },
    });
  }
  return (
    <div>
      <Script src="https://www.dropbox.com/static/api/2/dropins.js" id="dropboxjs" data-app-key={DROPBOX_KEY} />
      <KindPicker kind={kind} setKind={setKind} allowTraining={allowTraining} setAllowTraining={setAllowTraining} />
      <Button onClick={open} loading={busy}><Droplet /> Choose from Dropbox</Button>
    </div>
  );
}

function ArenaImport({ boardId, onDone }: { boardId?: string; onDone: () => void }) {
  const ws = useWorkspace();
  const invalidate = useInvalidate();
  const [busy, setBusy] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["arena-channels"],
    queryFn: () => apiFetch<{ configured: boolean; connected: boolean; username?: string | null; channels: { slug: string; title: string; length: number | null }[] }>("/api/import/arena/channels"),
  });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data?.configured) return <NotConfigured what="Are.na" vars="ARENA_CLIENT_ID and ARENA_CLIENT_SECRET" />;
  if (!q.data.connected) {
    return (
      <div>
        <Button onClick={() => (window.location.href = `/api/import/arena?workspace=${ws.slug}`)}><Grid3x3 /> Connect Are.na</Button>
        <p className="mt-3 text-xs text-muted-foreground">Official OAuth. We only list channels you own, and forget the Are.na token after an hour.</p>
      </div>
    );
  }
  async function importChannel(slug: string) {
    setBusy(slug);
    try {
      const r = await apiFetch<{ results: UploadResult[] }>("/api/import/arena", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, board_id: boardId, channel_slug: slug }) });
      toast.success(summarize(r.results));
      invalidate();
      onDone();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="grid gap-2">
      <p className="text-sm">Signed in as <strong>{q.data.username}</strong>. Choose a channel:</p>
      {q.data.channels.length === 0 && <p className="text-sm text-muted-foreground">You don’t own any channels yet.</p>}
      {q.data.channels.map((c) => (
        <div key={c.slug} className="flex items-center justify-between rounded-md border p-2 text-sm">
          <span>{c.title} {c.length !== null && <span className="text-muted-foreground">· {c.length} blocks</span>}</span>
          <Button size="sm" variant="outline" loading={busy === c.slug} disabled={Boolean(busy)} onClick={() => importChannel(c.slug)}>Import</Button>
        </div>
      ))}
    </div>
  );
}

interface StockResult {
  id: string;
  thumbnail: string;
  title?: string | null;
  alt?: string | null;
  license?: string;
  attribution: string | { text: string; photographerUrl: string; unsplashUrl: string };
  landing?: string | null;
}

function StockSearch({ provider, boardId }: { provider: "openverse" | "unsplash"; boardId?: string }) {
  const ws = useWorkspace();
  const invalidate = useInvalidate();
  const [q, setQ] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [includeBy, setIncludeBy] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const search = useQuery({
    queryKey: ["stock", provider, submitted, includeBy],
    queryFn: () => apiFetch<{ configured?: boolean; results: StockResult[]; total?: number }>(`/api/stock/${provider}?q=${encodeURIComponent(submitted)}${includeBy ? "&include_by=1" : ""}`),
    enabled: Boolean(submitted),
    retry: false,
  });

  async function save() {
    setSaving(true);
    try {
      const r = await apiFetch<{ results: { error?: string; duplicate?: boolean }[] }>(`/api/stock/${provider}`, {
        method: "POST",
        body: JSON.stringify({ workspace_id: ws.id, board_id: boardId, ids: [...picked], ...(provider === "openverse" ? { include_by: includeBy } : {}) }),
      });
      const failed = r.results.filter((x) => x.error);
      toast.success(`${r.results.length - failed.length} saved to library`);
      if (failed.length) toast.error(failed[0]!.error!);
      setPicked(new Set());
      invalidate();
    } catch (e) {
      toast.error(e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); setSubmitted(q.trim()); }}>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={provider === "openverse" ? "Search CC0 images…" : "Search Unsplash…"} aria-label="Stock search" />
        <Button type="submit" variant="outline">Search</Button>
      </form>
      {provider === "openverse" && (
        <label className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={includeBy} onChange={(e) => setIncludeBy(e.target.checked)} />
          Also include CC BY (attribution required when published)
        </label>
      )}
      {search.data?.configured === false ? (
        <NotConfigured what="Unsplash" vars="UNSPLASH_ACCESS_KEY" />
      ) : search.isFetching ? (
        <Spinner />
      ) : search.error ? (
        <ErrorState error={search.error} onRetry={() => void search.refetch()} />
      ) : search.data ? (
        search.data.results.length === 0 ? (
          <p className="text-sm text-muted-foreground">No results.</p>
        ) : (
          <>
            <div className="grid max-h-96 grid-cols-3 gap-2 overflow-y-auto md:grid-cols-4">
              {search.data.results.map((r) => (
                <button
                  key={r.id}
                  onClick={() => setPicked((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })}
                  className={cn("relative overflow-hidden rounded border text-left", picked.has(r.id) && "ring-2 ring-accent")}
                  title={typeof r.attribution === "string" ? r.attribution : r.attribution.text}
                >
                  {/* Unsplash: hotlinked directly from images.unsplash.com per their guidelines. */}
                  <img src={r.thumbnail} alt={r.title ?? r.alt ?? ""} className="aspect-square w-full object-cover" loading="lazy" />
                  <span className="absolute bottom-0 left-0 right-0 truncate bg-black/60 px-1 text-[10px] text-paper">
                    {typeof r.attribution === "string" ? r.license?.toUpperCase() : r.attribution.text}
                  </span>
                </button>
              ))}
            </div>
            <div className="mt-3 flex items-center justify-between">
              <span className="text-xs text-muted-foreground">
                {provider === "unsplash" ? (
                  <>Photos from <a className="underline" href="https://unsplash.com/?utm_source=atelier&utm_medium=referral" target="_blank" rel="noreferrer">Unsplash</a></>
                ) : (
                  <>Results from <a className="underline" href="https://openverse.org" target="_blank" rel="noreferrer">Openverse</a></>
                )}
              </span>
              <Button disabled={picked.size === 0} loading={saving} onClick={save}>Save {picked.size || ""} to library</Button>
            </div>
          </>
        )
      ) : (
        <p className="text-sm text-muted-foreground">Search to browse openly licensed images.</p>
      )}
    </div>
  );
}

