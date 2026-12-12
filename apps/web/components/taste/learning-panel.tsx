"use client";
/** Brand page side cards: prediction accuracy (A8) and the "How Atelier learns" explainer (A7). */
import { Card } from "@/components/ui/primitives";
import { PASSIVE_CAP, SIGNAL_WEIGHTS, MIN_RESOLVED_PREDICTIONS, type AccuracySummary } from "@/lib/taste/weights";
import type { SignalKind } from "@/lib/taste/model";

export function AccuracyCard({ accuracy, trackName }: { accuracy: AccuracySummary; trackName: string }) {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <Card className="p-4" data-testid="accuracy-card">
      <h2 className="mb-2 text-sm font-medium">Prediction accuracy</h2>
      {accuracy.enough && accuracy.interval && accuracy.rate !== null ? (
        <>
          <p className="font-serif text-[26px] leading-tight" data-testid="accuracy-figure">{pct(accuracy.rate)}</p>
          <p className="mt-1 text-sm" data-testid="accuracy-sentence">{accuracy.sentence}.</p>
          <p className="mt-2 text-xs text-muted-foreground">
            95% interval {pct(accuracy.interval.low)} to {pct(accuracy.interval.high)}, from {accuracy.resolved} picks.
            {accuracy.chance !== null && ` Guessing at random would score about ${pct(accuracy.chance)}.`}
          </p>
        </>
      ) : (
        <>
          <p className="text-sm" data-testid="accuracy-sentence">{accuracy.sentence}.</p>
          <p className="mt-2 text-xs text-muted-foreground">
            A percentage appears after {MIN_RESOLVED_PREDICTIONS} picks. Each time you approve or favourite one draft out of a set, Atelier checks whether it was the one it ranked closest to {trackName}.
          </p>
        </>
      )}
      {accuracy.pending > 0 && <p className="mt-2 text-xs text-muted-foreground">{accuracy.pending} set{accuracy.pending === 1 ? "" : "s"} of drafts waiting for a pick.</p>}
    </Card>
  );
}

const INTENTIONAL: SignalKind[] = ["favourite", "approve", "region_like", "quiz_pick", "reject", "dislike", "region_dislike"];
const PASSIVE: SignalKind[] = ["export", "save", "edit_accept", "engage", "view", "skip"];
const LABEL: Partial<Record<SignalKind, string>> = {
  region_like: "Like a part of an image",
  region_dislike: "Dislike a part of an image",
  quiz_pick: "Quiz or comparison pick",
};
const sign = (n: number) => (n > 0 ? `+${n.toFixed(1)}` : n.toFixed(1).replace("-", "−"));

export function LearningExplainer({ counts, weights, settingsHref }: { counts: Partial<Record<SignalKind, number>>; weights?: Partial<Record<SignalKind, number>>; settingsHref?: string }) {
  const w = (k: SignalKind) => weights?.[k] ?? SIGNAL_WEIGHTS[k].weight;
  const row = (k: SignalKind) => (
    <tr key={k}>
      <td className="py-0.5 pr-2">{LABEL[k] ?? SIGNAL_WEIGHTS[k].label}</td>
      <td className="py-0.5 pr-2 text-right font-mono tabular-nums">{sign(w(k))}</td>
      <td className="py-0.5 text-right font-mono tabular-nums text-muted-foreground" title="How many this profile has recorded">
        {k === "quiz_pick" ? (counts.quiz_pick ?? 0) + (counts.duel_win ?? 0) : k === "save" ? (counts.save ?? 0) + (counts.upload ?? 0) : counts[k] ?? 0}
      </td>
    </tr>
  );
  return (
    <Card className="p-4" data-testid="learning-explainer">
      <h2 className="mb-2 text-sm font-medium">How Atelier learns</h2>
      <p className="text-xs leading-relaxed text-muted-foreground">
        What you tell Atelier on purpose counts for more than what it notices you doing.
      </p>
      <table className="mt-3 w-full text-xs">
        <thead>
          <tr className="text-left text-muted-foreground"><th className="pb-1 font-normal">You tell it</th><th className="pb-1 text-right font-normal">Weight</th><th className="pb-1 text-right font-normal">So far</th></tr>
        </thead>
        <tbody>{INTENTIONAL.map(row)}</tbody>
        <thead>
          <tr className="text-left text-muted-foreground"><th className="pb-1 pt-3 font-normal">It notices</th><th /><th /></tr>
        </thead>
        <tbody>{PASSIVE.map(row)}</tbody>
      </table>
      <ul className="mt-3 list-disc space-y-1 pl-4 text-xs leading-relaxed text-muted-foreground">
        <li>What it notices adds up to at most {sign(PASSIVE_CAP)} per image.</li>
        <li>If anyone rejected an image, saving or exporting it cannot outweigh that.</li>
        <li>Changing a rating replaces the old one.</li>
        <li>Disliking a part of an image is about that part, not the whole image.</li>
        <li>Scrolling past an image is never read as disliking it.</li>
      </ul>
      {settingsHref && <p className="mt-3 text-xs"><a className="underline underline-offset-4" href={settingsHref} data-testid="weights-link">Change the weights, or keep single interactions out</a></p>}
    </Card>
  );
}
