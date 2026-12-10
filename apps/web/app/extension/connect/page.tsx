import { requireUser } from "@/lib/auth/session";
import { ConnectExtension } from "@/components/extension/connect";

export const metadata = { title: "Connect the extension · Atelier" };

export default async function ConnectPage({ searchParams }: { searchParams: Promise<{ ext?: string }> }) {
  const { ext } = await searchParams;
  const user = await requireUser(`/extension/connect${ext ? `?ext=${ext}` : ""}`);
  const extId = ext && /^[a-p]{32}$/.test(ext) ? ext : null;
  return (
    <main className="mx-auto max-w-lg px-6 py-20">
      <h1 className="font-serif text-3xl">Connect the Atelier extension</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Signed in as {user.email}. This creates a revocable token that lets the extension save images you choose — one at a time — into your workspaces.
        It cannot read your other accounts, cookies or browsing history.
      </p>
      <ConnectExtension extId={extId} email={user.email} />
    </main>
  );
}
