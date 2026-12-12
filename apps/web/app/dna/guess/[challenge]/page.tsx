import type { Metadata } from "next";
import { RateLimitError } from "@/lib/rate-limit";
import { challengeByToken } from "@/lib/dna/social";
import { dnaRateLimit } from "@/lib/dna/sessions";
import { DnaShell, Unavailable } from "@/components/dna/shell";
import { GuessGame } from "@/components/dna/guess-game";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Guess their picks", robots: { index: false, follow: false, nocache: true } };

export default async function GuessPage({ params }: { params: Promise<{ challenge: string }> }) {
  try {
    await dnaRateLimit("view");
  } catch (e) {
    if (e instanceof RateLimitError) return <DnaShell><Unavailable title="Too many requests" text="Wait a minute and reload." /></DnaShell>;
    throw e;
  }
  const { challenge } = await params;
  const view = await challengeByToken(challenge);
  if (!view || view.pairs.length === 0) {
    return <DnaShell><Unavailable title="This game is not available" text="The person who made it has switched it off, or their result is gone." action={{ href: "/quiz", label: "Take the quiz yourself" }} /></DnaShell>;
  }
  return <DnaShell><GuessGame challenge={challenge} name={view.name} pairs={view.pairs} /></DnaShell>;
}
