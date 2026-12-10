import { useEffect, useState } from "react";
import { getSettings, setSettings } from "../lib/settings";
import { AuthError, fetchMe } from "../lib/api";
import type { MeResponse, Settings } from "../lib/types";

export function Popup() {
  const [s, setS] = useState<Settings | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    setError(null);
    const settings = await getSettings();
    setS(settings);
    if (!settings.token) return setLoading(false);
    try {
      const m = await fetchMe();
      setMe(m);
      if (!settings.workspaceId || !m.workspaces.some((w) => w.id === settings.workspaceId)) {
        const first = m.workspaces[0];
        await setSettings({ workspaceId: first?.id ?? null, boardId: null, email: m.user.email });
        setS({ ...settings, workspaceId: first?.id ?? null, boardId: null });
      }
    } catch (e) {
      if (e instanceof AuthError) await setSettings({ token: null });
      setError(e instanceof Error ? e.message : "Could not reach Atelier");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  if (!s || loading) return <div style={{ width: 320, padding: 16 }}>Loading…</div>;

  if (!s.token) {
    return (
      <div style={{ width: 320, padding: 16 }}>
        <h1>Atelier</h1>
        <p className="muted">Save images you find, one at a time, into your private brand library.</p>
        {error && <p className="error">{error}</p>}
        <button onClick={() => chrome.tabs.create({ url: `${s.appUrl}/extension/connect?ext=${chrome.runtime.id}` })}>Connect your Atelier account</button>
        <p className="muted">You’ll sign in on Atelier; we never see passwords for other sites.</p>
      </div>
    );
  }

  const ws = me?.workspaces.find((w) => w.id === s.workspaceId);
  async function screenshot() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== undefined) await chrome.tabs.sendMessage(tab.id, { type: "start-selection" }).catch(() => undefined);
    window.close();
  }

  return (
    <div style={{ width: 340, padding: 16 }}>
      <div className="row">
        <h1>Atelier</h1>
        <span className="muted" title="Signed in">● {me?.user.email}</span>
      </div>
      {error && <p className="error">{error}</p>}
      <label>
        Workspace
        <select value={s.workspaceId ?? ""} onChange={async (e) => { await setSettings({ workspaceId: e.target.value, boardId: null }); setS({ ...s, workspaceId: e.target.value, boardId: null }); }}>
          {me?.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
      </label>
      <label>
        Board (optional)
        <select value={s.boardId ?? ""} onChange={async (e) => { const v = e.target.value || null; await setSettings({ boardId: v }); setS({ ...s, boardId: v }); }}>
          <option value="">Library only</option>
          {ws?.boards.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>
      <div className="row" style={{ margin: "12px 0" }}>
        <button onClick={screenshot}>Screenshot a selection</button>
        {ws && <button className="secondary" onClick={() => chrome.tabs.create({ url: `${s.appUrl}/w/${ws.slug}/library` })}>Open library</button>}
      </div>
      <p className="muted">Hover an image and click <strong>✦ Save</strong>, or right-click → “Save image to Atelier”.</p>
      <div>
        <strong>Last saves</strong>
        {me?.recent.length ? (
          <div className="recent">
            {me.recent.map((r) => (
              <a key={r.id} href={r.page_url ?? "#"} target="_blank" rel="noreferrer" title={r.title ?? ""}>
                <img src={r.thumb_url} alt={r.title ?? ""} />
              </a>
            ))}
          </div>
        ) : (
          <p className="muted">Nothing saved yet.</p>
        )}
      </div>
    </div>
  );
}
