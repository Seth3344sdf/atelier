import { Quiz } from "@/components/dna/quiz";
import { QUIZ_LENGTH } from "@/lib/dna/adaptive";
import { QUIZ_IMAGES, publicImage } from "@/lib/dna/quiz-set";
import { sessionByToken } from "@/lib/dna/sessions";

export const metadata = {
  title: "The 60-second taste quiz",
  description: "Fourteen quick picture comparisons. Get a name, a palette and a moodboard for what you keep choosing. No account needed.",
};

// Four pictures for the opening screen: one from each corner of the set.
const COVER = ["q-001", "q-063", "q-029", "q-022"];

export default async function QuizPage({ searchParams }: { searchParams: Promise<{ vs?: string; from?: string }> }) {
  const { vs, from } = await searchParams;
  // A comparison link only works while the friend's result is still shared.
  const friend = vs ? await sessionByToken(vs).catch(() => null) : null;
  const vsOk = Boolean(friend && friend.status === "complete" && friend.visibility === "link");
  const cover = COVER.flatMap((id) => { const i = QUIZ_IMAGES.find((x) => x.id === id); return i ? [publicImage(i)] : []; });
  return (
    <Quiz
      total={QUIZ_LENGTH}
      cover={cover}
      vs={vsOk ? vs! : null}
      vsName={vsOk ? friend!.result?.name ?? null : null}
      vsUnavailable={Boolean(vs) && !vsOk}
      fromOnboarding={from === "onboarding"}
      ready={QUIZ_IMAGES.length >= QUIZ_LENGTH * 2}
    />
  );
}
