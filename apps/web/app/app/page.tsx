import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { defaultWorkspacePath } from "@/lib/workspace";

export default async function AppEntry() {
  const user = await requireUser("/app");
  redirect(await defaultWorkspacePath(user));
}
