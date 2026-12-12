import { requireWorkspace } from "@/lib/workspace";
import { env } from "@/lib/env";
import { personalTrack } from "@/lib/dna/claim";
import { makeCost } from "@/lib/dna/make";
import { MAKE_KINDS } from "@/lib/dna/make-kinds";
import { TYPE_PAIRINGS } from "@/lib/dna/profile";
import { latestSessionFor } from "@/lib/dna/sessions";
import { MakeView } from "@/components/dna/make-view";

export const metadata = { title: "Make something from your taste · Atelier" };
export const dynamic = "force-dynamic";

export default async function MakePage({ params }: { params: Promise<{ workspaceSlug: string }> }) {
  const { workspaceSlug } = await params;
  const { user, ws, role } = await requireWorkspace(workspaceSlug);
  const [track, latest] = await Promise.all([personalTrack(user.id, ws.id, false), latestSessionFor(null, user.id)]);
  const result = latest?.result ?? null;
  const pairing = result ? TYPE_PAIRINGS.find((p) => p.id === result.type) ?? null : null;
  return (
    <MakeView
      canEdit={role !== "viewer"}
      personal={Boolean(track)}
      costs={Object.fromEntries(MAKE_KINDS.map((k) => [k, makeCost(k)])) as Record<(typeof MAKE_KINDS)[number], number>}
      localProvider={env().imageProvider === "local"}
      taste={result ? { name: result.name, palette: result.palette, pairing } : null}
    />
  );
}
