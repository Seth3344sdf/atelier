export const metadata = { title: "Terms of Service" };

export default function Terms() {
  return (
    <main className="prose mx-auto max-w-3xl px-6 py-16 text-sm leading-relaxed">
      <h1 className="font-serif text-4xl">Terms of Service</h1>
      <p className="mt-4 text-muted-foreground">Last updated: December 2026. This is a template and must be reviewed by counsel before launch.</p>
      <h2 className="mt-8 font-serif text-[26px] leading-tight">1. Your content</h2>
      <p>You keep all rights to content you upload. You grant Atelier a limited licence to store, process and display it solely to operate the service for your workspace.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">2. Saving images from the web</h2>
      <p>The browser extension saves one image per click, for your private reference. You are responsible for how you use saved images. Saved third-party images are kept private to your workspace, used only as temporary references for generation, and never used to train or fine-tune any model.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">3. Prohibited uses</h2>
      <p>No automated or bulk collection, no scraping, no sharing credentials for other services, no uploading content you have no right to use, and no attempts to bypass rate limits or access other workspaces.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">4. AI training</h2>
      <p>We never train shared or global models on your data. Only assets you explicitly mark “we own this — allow AI training” may be used, and only for your own workspace’s models.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">5. Copyright and repeat infringers</h2>
      <p>We respond to valid notices under the DMCA (see /copyright). Accounts that receive three valid strikes are terminated.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">6. Credits and billing</h2>
      <p>Credits are consumed when generations are reserved and refunded automatically if a generation fails. Subscriptions renew monthly until cancelled.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">7. Disclaimers</h2>
      <p>The service is provided “as is”. Generated images may resemble existing works; review outputs before publishing.</p>
    </main>
  );
}
