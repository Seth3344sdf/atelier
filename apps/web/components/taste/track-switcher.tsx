"use client";
/**
 * Brand page: switch between taste profiles (A10), create, rename, pause, reset and delete them (A14).
 * Reset and delete need the profile's name typed out; the server checks it again and audits both.
 */
import { useState } from "react";
import { Plus, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge, Input, Label, Select } from "@/components/ui/primitives";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { TRACK_KINDS, TRACK_KIND_LABEL, type TrackKind } from "@/lib/taste/model";

export interface TrackTab {
  id: string;
  kind: TrackKind;
  name: string;
  is_default: boolean;
  is_mine: boolean;
  learning_paused: boolean;
}

const KIND_HELP: Record<TrackKind, string> = {
  brand: "Shared by the workspace. The look everything follows by default.",
  personal: "Yours alone. Other members cannot see or use it.",
  professional: "Shared. Your working taste as a designer, apart from any one brand.",
  client: "Shared. What one client likes and rejects.",
};

export function TrackSwitcher({ tracks, currentId, editable, onSelect, onChanged }: {
  tracks: TrackTab[];
  currentId: string;
  editable: boolean;
  onSelect: (id: string | null) => void;
  onChanged: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState(false);
  const current = tracks.find((t) => t.id === currentId);
  return (
    <div className="mb-6 flex flex-wrap items-center gap-2 border-b border-border pb-3" data-testid="track-switcher">
      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="Taste profiles">
        {tracks.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={t.id === currentId}
            onClick={() => onSelect(t.is_default ? null : t.id)}
            data-testid="track-tab"
            data-track-id={t.id}
            className={cn("flex items-center gap-2 rounded-md px-3 py-1.5 text-sm transition-colors", t.id === currentId ? "bg-muted text-ink" : "text-muted-foreground hover:bg-ink/[0.05] hover:text-ink")}
          >
            {t.name}
            {!(t.kind === "brand" && t.is_default) && <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">{t.kind === "personal" ? "only you" : TRACK_KIND_LABEL[t.kind]}</span>}
            {t.learning_paused && <Badge tone="warning">paused</Badge>}
          </button>
        ))}
      </div>
      {editable && (
        <div className="ml-auto flex items-center gap-1">
          {current && <Button variant="ghost" size="sm" onClick={() => setManaging(true)} data-testid="manage-track"><Settings2 /> Manage</Button>}
          <Button variant="ghost" size="sm" onClick={() => setCreating(true)} data-testid="new-track"><Plus /> New profile</Button>
        </div>
      )}
      <CreateDialog open={creating} onOpenChange={setCreating} tracks={tracks} onCreated={(id) => { onChanged(); onSelect(id); }} />
      {current && <ManageDialog key={current.id} open={managing} onOpenChange={setManaging} track={current} canDelete={current.kind !== "brand" || tracks.filter((t) => t.kind === "brand").length > 1}
        onChanged={onChanged} onDeleted={() => { onSelect(null); onChanged(); }} />}
    </div>
  );
}

function CreateDialog({ open, onOpenChange, tracks, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; tracks: TrackTab[]; onCreated: (id: string) => void }) {
  const ws = useWorkspace();
  const [kind, setKind] = useState<TrackKind>("personal");
  const [name, setName] = useState("");
  const [seed, setSeed] = useState("");
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try {
      const r = await apiFetch<{ track: { id: string; name: string } }>("/api/taste/tracks", {
        method: "POST",
        body: JSON.stringify({ workspace_id: ws.id, kind, name: name.trim() || undefined, seed_from_track_id: seed || null }),
      });
      toast.success(`Created “${r.track.name}”`);
      onOpenChange(false);
      setName("");
      setSeed("");
      onCreated(r.track.id);
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New taste profile" description="A separate set of preferences with its own history. It learns only from what you rate and mark while using it.">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">Kind</legend>
            {TRACK_KINDS.map((k) => (
              <label key={k} className={cn("flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm", kind === k ? "border-ink/50" : "border-border")}>
                <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="mt-1" data-testid={`track-kind-${k}`} />
                <span><span className="font-medium">{TRACK_KIND_LABEL[k]}</span><span className="block text-xs text-muted-foreground">{KIND_HELP[k]}</span></span>
              </label>
            ))}
          </fieldset>
          <div className="grid gap-1.5">
            <Label htmlFor="track-name">Name</Label>
            <Input id="track-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder={kind === "client" ? "Client name" : TRACK_KIND_LABEL[kind]} data-testid="track-name" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="track-seed">Start from</Label>
            <Select id="track-seed" value={seed} onChange={(e) => setSeed(e.target.value)} className="w-full" data-testid="track-seed">
              <option value="">Nothing: learn from scratch</option>
              {tracks.map((t) => <option key={t.id} value={t.id}>A copy of {t.name}</option>)}
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={busy} data-testid="create-track">Create profile</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ManageDialog({ open, onOpenChange, track, canDelete, onChanged, onDeleted }: { open: boolean; onOpenChange: (o: boolean) => void; track: TrackTab; canDelete: boolean; onChanged: () => void; onDeleted: () => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState(track.name);
  const [danger, setDanger] = useState<"reset" | "delete" | null>(null);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const matches = confirm.trim().toLowerCase() === track.name.trim().toLowerCase();

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  }
  const rename = () => run(async () => {
    await apiFetch(`/api/taste/tracks/${track.id}`, { method: "PATCH", body: JSON.stringify({ workspace_id: ws.id, name }) });
    toast.success("Renamed");
    onChanged();
  });
  const pause = (paused: boolean) => run(async () => {
    await apiFetch("/api/taste", { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: "pause", track_id: track.id, paused }) });
    toast.success(paused ? "Learning paused. Nothing new is recorded for this profile." : "Learning resumed");
    onChanged();
  });
  const destroy = () => run(async () => {
    await apiFetch(`/api/taste/tracks/${track.id}`, { method: "POST", body: JSON.stringify({ workspace_id: ws.id, action: danger, confirm }) });
    toast.success(danger === "reset" ? "Reset. Everything this profile had learned is gone." : `Deleted “${track.name}”`);
    onOpenChange(false);
    setDanger(null);
    setConfirm("");
    if (danger === "delete") onDeleted();
    else onChanged();
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) { setDanger(null); setConfirm(""); } }}>
      <DialogContent title={`Manage “${track.name}”`}>
        <div className="grid gap-6">
          <form className="grid gap-1.5" onSubmit={(e) => { e.preventDefault(); void rename(); }}>
            <Label htmlFor="rename-track">Name</Label>
            <div className="flex gap-2">
              <Input id="rename-track" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} data-testid="rename-track-input" />
              <Button type="submit" variant="outline" disabled={busy || !name.trim() || name.trim() === track.name} data-testid="rename-track">Rename</Button>
            </div>
          </form>

          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-sm font-medium">{track.learning_paused ? "Learning is paused" : "Learning is on"}</p>
              <p className="text-xs text-muted-foreground">While paused, ratings, saves and marked parts are not recorded for this profile and it does not rebuild on its own.</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void pause(!track.learning_paused)} disabled={busy} data-testid="pause-learning">{track.learning_paused ? "Resume" : "Pause"}</Button>
          </div>

          <div className="grid gap-3 border-t border-border pt-5">
            {danger === null ? (
              <>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium">Reset what Atelier learned</p>
                    <p className="text-xs text-muted-foreground">Clears this profile&apos;s ratings, marked parts, locks, accuracy record and every learned version. Your brand kit and images stay.</p>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => setDanger("reset")} data-testid="reset-track">Reset</Button>
                </div>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium">Delete profile</p>
                    <p className="text-xs text-muted-foreground">{canDelete ? "Removes the profile and everything it learned. Images stay." : "This is the only brand profile, so it cannot be deleted. Reset it instead."}</p>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => setDanger("delete")} disabled={!canDelete} data-testid="delete-track">Delete</Button>
                </div>
              </>
            ) : (
              <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); if (matches) void destroy(); }} data-testid="confirm-danger">
                <p className="text-sm">
                  {danger === "reset"
                    ? "This clears everything this profile learned. It cannot be undone. Atelier starts again from your images and brand kit at the next rebuild."
                    : "This deletes the profile with its history. It cannot be undone."}
                </p>
                <div className="grid gap-1.5">
                  <Label htmlFor="confirm-name">Type “{track.name}” to confirm</Label>
                  <Input id="confirm-name" autoFocus value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" data-testid="confirm-name" />
                </div>
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="ghost" onClick={() => { setDanger(null); setConfirm(""); }}>Cancel</Button>
                  <Button type="submit" variant="danger" disabled={!matches} loading={busy} data-testid="confirm-danger-button">{danger === "reset" ? "Reset profile" : "Delete profile"}</Button>
                </div>
              </form>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
