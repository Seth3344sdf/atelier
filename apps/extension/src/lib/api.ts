import type { MeResponse, SaveResult } from "./types";
import { getSettings } from "./settings";

export class AuthError extends Error {}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const s = await getSettings();
  if (!s.token) throw new AuthError("Not connected");
  const res = await fetch(`${s.appUrl}${path}`, {
    ...init,
    credentials: "omit",
    headers: { Authorization: `Bearer ${s.token}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as { message?: string } & T;
  if (res.status === 401) throw new AuthError("Session expired — reconnect Atelier");
  if (!res.ok) throw new Error(body.message ?? `Request failed (${res.status})`);
  return body;
}

export function fetchMe(): Promise<MeResponse> {
  return call<MeResponse>("/api/extension/me");
}

export async function saveToAtelier(body: Record<string, unknown>): Promise<SaveResult> {
  try {
    const r = await call<{ id: string; duplicate: boolean; library_url: string }>("/api/extension/save", { method: "POST", body: JSON.stringify(body) });
    return { ok: true, duplicate: r.duplicate, library_url: r.library_url };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Save failed" };
  }
}
