import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { latestSessionFor, readOwner } from "@/lib/dna/sessions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your taste results", robots: { index: false, follow: false } };

/** Alias: your newest Taste DNA result (this browser's or your account's), or the quiz when there is none. */
export default async function TasteResults() {
  const [owner, user] = await Promise.all([readOwner(), getSessionUser().catch(() => null)]);
  const latest = await latestSessionFor(owner, user?.id ?? null);
  redirect(latest ? `/dna/${latest.token}` : "/quiz");
}
