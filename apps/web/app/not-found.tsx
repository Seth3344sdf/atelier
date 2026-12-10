import Link from "next/link";
export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center text-center">
      <h1 className="font-serif text-3xl">Not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">That page doesn’t exist or you don’t have access.</p>
      <Link href="/" className="mt-6 text-sm underline">Go home</Link>
    </main>
  );
}
