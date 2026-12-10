import type { Settings } from "./types";

export const DEFAULT_APP_URL = (import.meta.env.VITE_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");

export const DEFAULTS: Settings = {
  appUrl: DEFAULT_APP_URL,
  token: null,
  email: null,
  workspaceId: null,
  boardId: null,
  hoverButton: true,
  minSize: 150,
};

/** The token lives in chrome.storage.local (never sync) and is only sent to appUrl. */
export async function getSettings(): Promise<Settings> {
  const raw = (await chrome.storage.local.get(Object.keys(DEFAULTS) as (keyof Settings)[])) as Partial<Settings>;
  return { ...DEFAULTS, ...raw };
}

export async function setSettings(patch: Partial<Settings>): Promise<void> {
  await chrome.storage.local.set(patch);
}
