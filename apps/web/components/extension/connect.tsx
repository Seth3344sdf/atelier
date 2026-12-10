"use client";
import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/primitives";
import { apiFetch } from "@/lib/utils";

interface ChromeRuntime {
  sendMessage: (extId: string, msg: unknown, cb: (r: { ok?: boolean } | undefined) => void) => void;
  lastError?: { message?: string };
}

export function ConnectExtension({ extId, email }: { extId: string | null; email: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "manual">("idle");
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function connect() {
    setState("busy");
    setError(null);
    try {
      const r = await apiFetch<{ token: string }>("/api/extension/auth", { method: "POST", body: JSON.stringify({ label: "Chrome extension" }) });
      const runtime = (globalThis as unknown as { chrome?: { runtime?: ChromeRuntime } }).chrome?.runtime;
      if (extId && runtime?.sendMessage) {
        runtime.sendMessage(extId, { type: "atelier:token", token: r.token, email }, (resp) => {
          if (resp?.ok) setState("done");
          else {
            setToken(r.token);
            setState("manual");
          }
        });
      } else {
        setToken(r.token);
        setState("manual");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
      setState("idle");
    }
  }

  if (state === "done") {
    return (
      <div className="mt-8 flex items-center gap-2 rounded-lg border bg-white p-4" data-testid="ext-connected">
        <CheckCircle2 className="size-5 text-success" /> Connected. You can close this tab and start saving.
      </div>
    );
  }
  return (
    <div className="mt-8 space-y-4">
      <Button onClick={connect} loading={state === "busy"} data-testid="connect-extension">Connect extension</Button>
      {error && <p className="text-sm text-danger">{error}</p>}
      {state === "manual" && token && (
        <div className="space-y-2 rounded-lg border bg-white p-4 text-sm">
          <p>We couldn’t reach the extension automatically. Paste this token into the extension’s options page. It is shown only once.</p>
          <Input readOnly value={token} onFocus={(e) => e.target.select()} aria-label="Extension token" />
        </div>
      )}
    </div>
  );
}
