import type { Metadata } from "next";
import { env } from "@/lib/env";
import { loadResultView } from "@/lib/dna/view";
import { leanLine } from "@/lib/dna/cards";
import { DnaShell, Unavailable } from "@/components/dna/shell";
import { ResultView } from "@/components/dna/result-view";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ claim?: string; from?: string }> };

// Link-only: never indexed, and the preview card is only described when the result is shared.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const base: Metadata = { title: "Taste DNA", robots: { index: false, follow: false, nocache: true } };
  const view = await loadResultView(token).catch(() => null);
  if (!view || view.state !== "ok" || view.visibility !== "link") return base;
  const image = `${env().APP_URL}/api/dna/${view.token}/card/link`;
  const description = `${leanLine(view.result.scores)}. A taste profile from fourteen picture comparisons on Atelier.`;
  return {
    ...base,
    title: `${view.result.name} · Taste DNA`,
    description,
    openGraph: { title: `${view.result.name} · Taste DNA`, description, images: [{ url: image, width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image", title: `${view.result.name} · Taste DNA`, description, images: [image] },
  };
}

export default async function DnaPage({ params, searchParams }: Props) {
  const { token } = await params;
  const { claim, from } = await searchParams;
  const view = await loadResultView(token);
  if (view.state === "limited") {
    return <DnaShell><Unavailable title="Too many requests" text="This page has been opened too often from your connection. Wait a minute and reload." /></DnaShell>;
  }
  if (view.state === "missing") {
    return <DnaShell><Unavailable title="This result is not available" text="It may be private, switched off or deleted by the person who made it. You can find your own taste in about a minute." action={{ href: "/quiz", label: "Take the quiz" }} /></DnaShell>;
  }
  if (view.state === "unfinished") {
    return <DnaShell><Unavailable title="This quiz is not finished" text="Pick up where you left off: your answers so far are kept." action={{ href: "/quiz", label: "Continue the quiz" }} /></DnaShell>;
  }
  return (
    <DnaShell cta={view.owner ? null : { href: `/quiz?vs=${view.token}`, label: "Compare your taste" }}>
      <ResultView view={view} autoClaim={claim === "1"} fromOnboarding={from === "onboarding"} appUrl={env().APP_URL} />
    </DnaShell>
  );
}
