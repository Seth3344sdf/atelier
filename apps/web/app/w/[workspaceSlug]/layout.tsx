import { requireWorkspace } from "@/lib/workspace";
import { memberRole } from "@/lib/agency/policies";
import { isWorkspaceAdmin } from "@/lib/agency/roles";
import { env } from "@/lib/env";
import { WorkspaceProvider } from "@/components/shell/workspace-context";
import { Sidebar } from "@/components/shell/sidebar";
import { FeedbackPrompt } from "@/components/shell/feedback-prompt";

export default async function WorkspaceLayout({ children, params }: { children: React.ReactNode; params: Promise<{ workspaceSlug: string }> }) {
  const { workspaceSlug } = await params;
  const { user, ws, role } = await requireWorkspace(workspaceSlug);
  const member = await memberRole(ws.id, user.id);
  const e = env();
  return (
    <WorkspaceProvider
      value={{
        id: ws.id,
        slug: ws.slug,
        name: ws.name,
        role,
        plan: ws.plan,
        credits: ws.credits_balance,
        userId: user.id,
        userEmail: user.email,
        supabase: e.NEXT_PUBLIC_SUPABASE_URL && e.NEXT_PUBLIC_SUPABASE_ANON_KEY ? { url: e.NEXT_PUBLIC_SUPABASE_URL, anonKey: e.NEXT_PUBLIC_SUPABASE_ANON_KEY } : null,
      }}
    >
      <div className="flex h-screen overflow-hidden">
        <Sidebar isAdmin={user.isAdmin} isWorkspaceAdmin={Boolean(member && isWorkspaceAdmin(member))} />
        <main className="flex-1 overflow-y-auto">{children}</main>
      </div>
      {ws.founding_member && <FeedbackPrompt />}
    </WorkspaceProvider>
  );
}
