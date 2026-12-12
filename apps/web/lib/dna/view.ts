import "server-only";
/** Everything the Taste DNA page needs, shaped for the page and filtered by who is looking. */
import { getSessionUser } from "../auth/session";
import { serviceDb } from "../db";
import { RateLimitError } from "../rate-limit";
import { TYPE_PAIRINGS, type TypePairing } from "./profile";
import { publicImages, type PublicImage } from "./quiz-set";
import type { DnaResult } from "./result";
import { comparisonsFor, guessRoundsFor } from "./social";
import { canView, dnaRateLimit, isOwner, readOwner, sessionByToken, type Visibility } from "./sessions";

export type ResultView =
  | { state: "missing" }
  | { state: "limited" }
  | { state: "unfinished"; token: string }
  | {
      state: "ok";
      token: string;
      result: DnaResult;
      images: PublicImage[];
      pairing: TypePairing;
      completedAt: Date;
      visibility: Visibility;
      owner: boolean;
      signedIn: boolean;
      claimed: boolean;
      /** The workspace the result was saved to, when the viewer owns it. */
      workspaceSlug: string | null;
      challengeToken: string | null;
      comparisons: { compare_token: string; name: string; completed_at: Date }[];
      guessRounds: { score: number; total: number; completed_at: Date }[];
    };

export async function loadResultView(token: string): Promise<ResultView> {
  try {
    await dnaRateLimit("view");
  } catch (e) {
    if (e instanceof RateLimitError) return { state: "limited" };
    throw e;
  }
  const session = await sessionByToken(token);
  if (!session) return { state: "missing" };
  const [ownerSecret, user] = await Promise.all([readOwner(), getSessionUser().catch(() => null)]);
  const owner = isOwner(session, ownerSecret, user);
  if (!canView(session, ownerSecret, user)) return { state: "missing" };
  if (session.status !== "complete" || !session.result) return owner ? { state: "unfinished", token: session.token } : { state: "missing" };
  let workspaceSlug: string | null = null;
  if (owner && user && session.workspace_id) {
    const [w] = await serviceDb()<{ slug: string }[]>`
      select w.slug from workspaces w join workspace_members m on m.workspace_id = w.id and m.user_id = ${user.id} where w.id = ${session.workspace_id}`;
    workspaceSlug = w?.slug ?? null;
  }
  const [comparisons, guessRounds] = owner ? await Promise.all([comparisonsFor(session.id), guessRoundsFor(session.id)]) : [[], []];
  return {
    state: "ok",
    token: session.token,
    result: session.result,
    images: publicImages(session.result.moodboard),
    pairing: TYPE_PAIRINGS.find((p) => p.id === session.result!.type) ?? TYPE_PAIRINGS[0]!,
    completedAt: session.completed_at ?? session.created_at,
    visibility: session.visibility,
    owner,
    signedIn: Boolean(user),
    claimed: Boolean(session.claimed_at && session.user_id),
    workspaceSlug,
    challengeToken: owner ? session.challenge_token : null,
    comparisons,
    guessRounds,
  };
}
