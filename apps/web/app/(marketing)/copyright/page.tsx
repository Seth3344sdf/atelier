import { DmcaForm } from "@/components/legal/dmca-form";

export const metadata = { title: "Copyright & DMCA" };

export default function Copyright() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16 text-sm leading-relaxed">
      <h1 className="font-serif text-4xl">Copyright & DMCA</h1>
      <p className="mt-4">
        Atelier respects creators. Our extension saves one image per user click into a private workspace, keeps the source link and licence with every
        image, and never uses saved third-party images to train any model. We do not scrape sites or import boards in bulk.
      </p>
      <h2 className="mt-8 font-serif text-[26px] leading-tight">Reporting infringement</h2>
      <p>
        If you believe content stored in Atelier infringes your copyright, submit the notice below. Include the URL of your original work or the URL where
        you saw the copy (for example the original page an image was saved from, or an Atelier asset or export link). We review every notice, remove
        matching content, notify the user who saved it, and record a strike.
      </p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">Repeat infringers</h2>
      <p>Accounts that receive three valid strikes are suspended.</p>
      <h2 className="mt-6 font-serif text-[26px] leading-tight">Counter-notice</h2>
      <p>If your content was removed in error, reply to the removal email with a counter-notice that meets 17 U.S.C. § 512(g)(3).</p>
      <div className="mt-10 rounded-lg border bg-white p-6">
        <h2 className="font-serif text-[26px] leading-tight">Submit a notice</h2>
        <DmcaForm />
      </div>
    </main>
  );
}
