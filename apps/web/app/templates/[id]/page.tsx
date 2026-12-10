import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { listWorkspaces } from "@/lib/workspace";

/** Stable link used in template attributions: opens the template in your workspace's gallery. */
export default async function TemplateLink({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const user = await requireUser(`/templates/${id}`);
  const ws = (await listWorkspaces(user.id))[0];
  if (!ws) redirect("/onboarding");
  redirect(`/w/${ws.slug}/boards?template=${id}`);
}
