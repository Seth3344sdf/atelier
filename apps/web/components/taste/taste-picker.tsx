"use client";
/**
 * A small "Taste" picker for anywhere that starts a generation (taste core, A10).
 *
 *   const [trackId, setTrackId] = useState<string | null>(null);   // null = the brand default
 *   <TastePicker value={trackId} onChange={setTrackId} />
 *   ...send `taste_track_id: trackId ?? undefined` with the generate request.
 *
 * Renders nothing while a workspace has only its brand profile, so it adds no clutter until
 * someone creates a second profile on the Brand page.
 */
import { useQuery } from "@tanstack/react-query";
import { Select } from "@/components/ui/primitives";
import { apiFetch, cn } from "@/lib/utils";
import { useWorkspace } from "@/components/shell/workspace-context";
import { TRACK_KIND_LABEL, type TrackKind } from "@/lib/taste/model";

export interface TrackOption {
  id: string;
  kind: TrackKind;
  name: string;
  is_default: boolean;
  is_mine: boolean;
  learning_paused: boolean;
  /** Current version number; null when the profile has not learned anything yet. */
  version: number | null;
}

export function useTasteTracks() {
  const ws = useWorkspace();
  return useQuery({ queryKey: ["taste-tracks", ws.id], queryFn: () => apiFetch<{ tracks: TrackOption[] }>(`/api/taste/tracks?workspace_id=${ws.id}`), staleTime: 30_000 });
}

export function TastePicker({ value, onChange, className, disabled }: { value: string | null; onChange: (trackId: string | null) => void; className?: string; disabled?: boolean }) {
  const q = useTasteTracks();
  const tracks = q.data?.tracks ?? [];
  if (tracks.length < 2) return null;
  const selected = tracks.find((t) => t.id === value) ?? tracks.find((t) => t.is_default);
  return (
    <label className={cn("flex items-center gap-2 text-sm", className)}>
      <span className="text-muted-foreground">Taste</span>
      <Select
        value={selected?.id ?? ""}
        disabled={disabled}
        onChange={(e) => onChange(tracks.find((t) => t.id === e.target.value)?.is_default ? null : e.target.value)}
        data-testid="taste-picker"
        className="h-8"
      >
        {tracks.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}{t.kind !== "brand" || !t.is_default ? ` · ${TRACK_KIND_LABEL[t.kind].toLowerCase()}` : ""}{t.version === null ? " (nothing learned yet)" : ""}
          </option>
        ))}
      </Select>
    </label>
  );
}
