import { DocumentView } from "@/components/director/document-view";

export const metadata = { title: "Document · Director · Atelier" };

/** A photoshoot brief or a creative strategy, printable. */
export default async function DirectorDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  return <DocumentView id={(await params).id} />;
}
