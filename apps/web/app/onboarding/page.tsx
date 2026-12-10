import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { listWorkspaces } from "@/lib/workspace";
import { env } from "@/lib/env";
import { WorkspaceProvider } from "@/components/shell/workspace-context";
import { OnboardingWizard } from "@/components/onboarding/wizard";
import { EmptyState } from "@/components/ui/primitives";

export const metadata = { title: "Set up your brand · Atelier" };

export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ ws?: string }> }) {
  const { ws: slug } = await searchParams;
  const user = await requireUser(`/onboarding${slug ? `?ws=${encodeURIComponent(slug)}` : ""}`);
  const list = await listWorkspaces(user.id);
  const ws = (slug && list.find((w) => w.slug === slug)) || list.find((w) => w.role === "owner" && !w.onboarding_completed_at) || list[0];
  if (!ws) {
    return (
      <main className="mx-auto max-w-lg px-6 py-24">
        <EmptyState title="No workspace yet" description="Your workspace is created when you first sign in. Try signing out and in again, or ask the workspace owner for an invite." />
      </main>
    );
  }
  if (ws.role !== "owner") redirect(`/w/${ws.slug}/library`);
  const e = env();
  return (
    <WorkspaceProvider
      value={{
        id: ws.id, slug: ws.slug, name: ws.name, role: ws.role, plan: ws.plan, credits: ws.credits_balance,
        userId: user.id, userEmail: user.email,
        supabase: e.NEXT_PUBLIC_SUPABASE_URL && e.NEXT_PUBLIC_SUPABASE_ANON_KEY ? { url: e.NEXT_PUBLIC_SUPABASE_URL, anonKey: e.NEXT_PUBLIC_SUPABASE_ANON_KEY } : null,
      }}
    >
      <Suspense>
        <OnboardingWizard initialStep={ws.onboarding_completed_at ? 7 : ws.onboarding_step} />
      </Suspense>
    </WorkspaceProvider>
  );
}
