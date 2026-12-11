"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";
import { supabaseBrowser } from "@/lib/supabase/client";

export function LoginForm(props: { next: string; mode: "supabase" | "local"; supabaseUrl: string | null; supabaseAnonKey: string | null; showDevLink: boolean }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [devLink, setDevLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const redirectTo = () => `${window.location.origin}/callback?next=${encodeURIComponent(props.next)}`;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    setError(null);
    try {
      if (props.mode === "supabase" && props.supabaseUrl && props.supabaseAnonKey) {
        const { error } = await supabaseBrowser(props.supabaseUrl, props.supabaseAnonKey).auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo() } });
        if (error) throw error;
      } else {
        const r = await apiFetch<{ ok: true; devLink?: string }>("/api/auth/magic-link", { method: "POST", body: JSON.stringify({ email, next: props.next }) });
        if (r.devLink) setDevLink(r.devLink);
      }
      setState("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send link");
      setState("idle");
    }
  }

  async function google() {
    if (!props.supabaseUrl || !props.supabaseAnonKey) return;
    await supabaseBrowser(props.supabaseUrl, props.supabaseAnonKey).auth.signInWithOAuth({ provider: "google", options: { redirectTo: redirectTo() } });
  }

  if (state === "sent") {
    return (
      <div className="mt-6 rounded-lg border border-border bg-white p-4 text-sm shadow-soft" role="status">
        <p>Check <strong>{email}</strong> for your sign-in link.</p>
        {devLink && props.showDevLink && (
          <p className="mt-3 text-muted-foreground">
            Dev mode (no email provider): <a className="text-accent underline" href={devLink} data-testid="dev-magic-link">open magic link</a>
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="mt-6 grid gap-4">
      <form onSubmit={submit} className="grid gap-3">
        <div className="grid gap-1">
          <Label htmlFor="email">Work email</Label>
          <Input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@brand.com" />
        </div>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        <Button type="submit" loading={state === "sending"}>Email me a magic link</Button>
      </form>
      {props.mode === "supabase" ? (
        <Button variant="outline" onClick={google}>Continue with Google</Button>
      ) : (
        <p className="text-xs text-muted-foreground">Google sign-in is available when Supabase Auth is configured.</p>
      )}
    </div>
  );
}
