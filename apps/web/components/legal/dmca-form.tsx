"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label, Textarea } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";

export function DmcaForm() {
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setState("sending");
    setError(null);
    try {
      await apiFetch("/api/dmca", {
        method: "POST",
        body: JSON.stringify({
          complainant_name: f.get("name"),
          complainant_email: f.get("email"),
          complainant_address: f.get("address") || undefined,
          work_description: f.get("work"),
          infringing_url: f.get("url"),
          statement_good_faith: f.get("good_faith") === "on",
          statement_accuracy: f.get("accuracy") === "on",
          signature: f.get("signature"),
        }),
      });
      setState("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to submit");
      setState("idle");
    }
  }
  if (state === "done") return <p className="mt-4 text-success" role="status">Thank you — your notice was received. We’ll email you when it has been reviewed.</p>;
  return (
    <form onSubmit={onSubmit} className="mt-4 grid gap-4" aria-label="DMCA notice">
      <div className="grid gap-1"><Label htmlFor="name">Full legal name</Label><Input id="name" name="name" required minLength={2} /></div>
      <div className="grid gap-1"><Label htmlFor="email">Email</Label><Input id="email" name="email" type="email" required /></div>
      <div className="grid gap-1"><Label htmlFor="address">Postal address (optional)</Label><Input id="address" name="address" /></div>
      <div className="grid gap-1"><Label htmlFor="work">Describe the copyrighted work</Label><Textarea id="work" name="work" required minLength={10} /></div>
      <div className="grid gap-1"><Label htmlFor="url">Infringing URL</Label><Input id="url" name="url" type="url" required placeholder="https://…" /></div>
      <label className="flex gap-2"><input type="checkbox" name="good_faith" required /> I have a good-faith belief that the use is not authorised by the copyright owner, its agent, or the law.</label>
      <label className="flex gap-2"><input type="checkbox" name="accuracy" required /> The information is accurate and, under penalty of perjury, I am the owner or authorised to act on the owner’s behalf.</label>
      <div className="grid gap-1"><Label htmlFor="signature">Electronic signature (type your full name)</Label><Input id="signature" name="signature" required minLength={2} /></div>
      {error && <p className="text-danger" role="alert">{error}</p>}
      <Button type="submit" loading={state === "sending"}>Submit notice</Button>
    </form>
  );
}
