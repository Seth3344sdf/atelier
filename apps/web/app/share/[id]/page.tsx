import { redirect } from "next/navigation";
import { validToken } from "@/lib/dna/sessions";

/** Alias: /share/<id> is the Taste DNA page for that share token. The page itself decides who may see it. */
export default async function SharePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(validToken(id) ? `/dna/${id}` : "/quiz");
}
