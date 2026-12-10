import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { acceptInvite } from "@/lib/concierge";
import { syncSeats } from "@/lib/billing";

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const user = await requireUser(`/invite/${token}`);
  let result: { slug: string; workspaceId: string } | null = null;
  let error: string | null = null;
  try {
    result = await acceptInvite(token, user);
  } catch (e) {
    error = e instanceof Error ? e.message : "Could not accept invite";
  }
  if (result) {
    await syncSeats(result.workspaceId);
    redirect(`/w/${result.slug}/library`);
  }
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 text-center">
      <h1 className="font-serif text-3xl">Invite unavailable</h1>
      <p className="mt-3 text-sm text-muted-foreground">{error ?? "This invite has expired or was already used."}</p>
    </main>
  );
}
