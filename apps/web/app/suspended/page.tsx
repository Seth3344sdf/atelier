export default function Suspended() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-6 text-center">
      <h1 className="font-serif text-3xl">Account suspended</h1>
      <p className="mt-3 text-sm text-muted-foreground">
        This account was suspended under our repeat-infringer policy after three valid copyright notices. If you believe this is a mistake, reply to the
        notification email with a counter-notice.
      </p>
      <form action="/api/auth/logout" method="post" className="mt-6"><button className="text-sm underline">Sign out</button></form>
    </main>
  );
}
