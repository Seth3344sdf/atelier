import { useEffect, useState } from "react";
import { DEFAULT_APP_URL, getSettings, setSettings } from "../lib/settings";
import type { Settings } from "../lib/types";

export function Options() {
  const [s, setS] = useState<Settings | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    void getSettings().then(setS);
  }, []);
  if (!s) return null;

  async function save(patch: Partial<Settings>) {
    if (patch.appUrl && patch.appUrl !== s!.appUrl) {
      const origin = new URL(patch.appUrl).origin;
      // Changing servers requires host permission for that origin and drops the old token.
      const ok = await chrome.permissions.request({ origins: [`${origin}/*`] }).catch(() => false);
      if (!ok) return;
      patch = { ...patch, appUrl: origin, token: null, workspaceId: null, boardId: null };
    }
    await setSettings(patch);
    setS({ ...s!, ...patch });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  return (
    <div style={{ maxWidth: 520, margin: "40px auto", padding: 16 }}>
      <h1>Atelier extension</h1>
      <p className="muted">{s.token ? `Connected as ${s.email ?? "your account"}.` : "Not connected."}</p>
      <label>
        Atelier URL
        <input type="url" defaultValue={s.appUrl} onBlur={(e) => e.target.value && void save({ appUrl: e.target.value })} />
        <span className="muted">Default: {DEFAULT_APP_URL}</span>
      </label>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input type="checkbox" checked={s.hoverButton} onChange={(e) => void save({ hoverButton: e.target.checked })} />
        Show the ✦ Save button when hovering images
      </label>
      <label>
        Minimum image size for the hover button (px)
        <input type="number" min={50} max={1000} value={s.minSize} onChange={(e) => void save({ minSize: Math.max(50, Number(e.target.value) || 150) })} />
      </label>
      {!s.token && (
        <label>
          Paste a token from Atelier (only if automatic connection failed)
          <input type="text" placeholder="atx_…" onBlur={(e) => /^atx_[A-Za-z0-9_-]{20,}$/.test(e.target.value.trim()) && void save({ token: e.target.value.trim() })} />
        </label>
      )}
      {s.token && <button className="secondary" onClick={() => void save({ token: null, email: null, workspaceId: null, boardId: null })}>Disconnect</button>}
      {saved && <p className="muted">Saved.</p>}
      <p className="muted" style={{ marginTop: 24 }}>
        Privacy: the extension stores only a revocable Atelier token. It never reads cookies or passwords, and it only uploads an image when you click save.
        Saved images stay private to your workspace and are never used to train models.
      </p>
    </div>
  );
}
