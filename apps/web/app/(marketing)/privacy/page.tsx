export const metadata = { title: "Privacy Policy" };

export default function Privacy() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16 text-sm leading-relaxed">
      <h1 className="font-serif text-4xl">Privacy Policy</h1>
      <p className="mt-4 text-muted-foreground">Last updated: December 2026. Template — review with counsel before launch.</p>
      <h2 className="mt-8 font-serif text-[26px] leading-tight">What we store</h2>
      <p>Account email and profile; workspace content (images, boards, brand kit, taste profiles); for each saved image its origin, source URL, licence and attribution; billing records via Stripe; usage logs for rate limiting, security and cost accounting.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">What we never store</h2>
      <p>Passwords or session cookies for other services. Third-party sign-ins (Google Drive, Dropbox, Are.na) use the official pickers/OAuth; access tokens are used only for the import you start and are not retained.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">Isolation</h2>
      <p>All workspace data is private and enforced by Postgres Row Level Security. There is no public feed. Taste profiles are per workspace; we never train shared models on your data.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">Sub-processors</h2>
      <p>Supabase (database, auth, storage), Vercel (hosting), Inngest (jobs), fal.ai / Replicate (image models), Anthropic (image analysis), Stripe (payments), Resend (email). Images are sent to AI providers only to fulfil your requests.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">Your choices</h2>
      <p>You can export or delete your content at any time. Deleting a workspace removes its database rows and stored files.</p>
    </main>
  );
}
