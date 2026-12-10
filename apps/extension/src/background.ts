import { getSettings, setSettings } from "./lib/settings";
import { saveToAtelier } from "./lib/api";
import { cropDataUrl } from "./lib/crop";
import type { ExtMessage, SaveImagePayload, SaveResult, SelectionRect } from "./lib/types";

/**
 * Service worker. Every save is one image, triggered by one user gesture:
 * the hover button, the image context menu, or a dragged screenshot
 * selection. There is no "save all images on this page" and no board import.
 */

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "atelier-save-image", title: "Save image to Atelier", contexts: ["image"] });
    chrome.contextMenus.create({ id: "atelier-screenshot", title: "Save screenshot of selection", contexts: ["page", "selection", "link"] });
  });
});

async function notifyTab(tabId: number | undefined, msg: ExtMessage) {
  if (tabId === undefined) return;
  await chrome.tabs.sendMessage(tabId, msg).catch(() => undefined);
}

async function flashBadge(ok: boolean) {
  await chrome.action.setBadgeBackgroundColor({ color: ok ? "#2f7d4f" : "#b42318" });
  await chrome.action.setBadgeText({ text: ok ? "✓" : "!" });
  setTimeout(() => void chrome.action.setBadgeText({ text: "" }), 2500);
}

async function target(): Promise<{ workspace_id: string; board_id: string | null } | { error: string }> {
  const s = await getSettings();
  if (!s.token) return { error: "Connect Atelier first (click the extension icon)." };
  if (!s.workspaceId) return { error: "Choose a workspace in the Atelier popup first." };
  return { workspace_id: s.workspaceId, board_id: s.boardId };
}

async function saveImage(payload: SaveImagePayload, tabId?: number): Promise<SaveResult> {
  const t = await target();
  if ("error" in t) {
    await notifyTab(tabId, { type: "toast", tone: "error", message: t.error });
    return { ok: false, error: t.error };
  }
  if (!/^https?:/.test(payload.image_url)) {
    const error = "This image can't be fetched directly — use “Save screenshot of selection”.";
    await notifyTab(tabId, { type: "toast", tone: "error", message: error });
    return { ok: false, error };
  }
  const r = await saveToAtelier({ ...t, ...payload });
  await flashBadge(r.ok);
  await notifyTab(tabId, r.ok
    ? { type: "toast", tone: "ok", message: r.duplicate ? "Already in your library" : "Saved to Atelier", href: r.library_url }
    : { type: "toast", tone: "error", message: r.error });
  return r;
}

async function captureSelection(rect: SelectionRect, pageUrl: string, pageTitle: string, tab: chrome.tabs.Tab | undefined): Promise<SaveResult> {
  const t = await target();
  if ("error" in t) {
    await notifyTab(tab?.id, { type: "toast", tone: "error", message: t.error });
    return { ok: false, error: t.error };
  }
  try {
    const shot = await chrome.tabs.captureVisibleTab(tab?.windowId ?? chrome.windows.WINDOW_ID_CURRENT, { format: "png" });
    const cropped = await cropDataUrl(shot, rect);
    const r = await saveToAtelier({ ...t, screenshot_data_url: cropped, page_url: pageUrl, page_title: pageTitle, alt_text: "" });
    await flashBadge(r.ok);
    await notifyTab(tab?.id, r.ok ? { type: "toast", tone: "ok", message: "Screenshot saved to Atelier", href: r.library_url } : { type: "toast", tone: "error", message: r.error });
    return r;
  } catch (e) {
    const error = e instanceof Error ? e.message : "Capture failed";
    await notifyTab(tab?.id, { type: "toast", tone: "error", message: `Screenshot failed: ${error}` });
    return { ok: false, error };
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "atelier-save-image" && info.srcUrl) {
    void saveImage({ image_url: info.srcUrl, page_url: info.pageUrl ?? tab?.url ?? "", page_title: tab?.title ?? "", alt_text: "" }, tab?.id);
  }
  if (info.menuItemId === "atelier-screenshot") void notifyTab(tab?.id, { type: "start-selection" });
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "screenshot-selection") void notifyTab(tab?.id, { type: "start-selection" });
});

chrome.runtime.onMessage.addListener((msg: ExtMessage, sender, sendResponse) => {
  if (msg.type === "save-image") {
    void saveImage(msg.payload, sender.tab?.id).then(sendResponse);
    return true;
  }
  if (msg.type === "capture-selection") {
    void captureSelection(msg.rect, msg.page_url, msg.page_title, sender.tab).then(sendResponse);
    return true;
  }
  if (msg.type === "get-settings") {
    void getSettings().then((s) => sendResponse({ hoverButton: s.hoverButton, minSize: s.minSize, connected: Boolean(s.token) }));
    return true;
  }
  return false;
});

/** Token hand-off from the Atelier web app (/extension/connect), allowed only from APP_URL via externally_connectable. */
chrome.runtime.onMessageExternal.addListener((msg: unknown, sender, sendResponse) => {
  void (async () => {
    const s = await getSettings();
    const origin = sender.origin ?? (sender.url ? new URL(sender.url).origin : "");
    const m = msg as { type?: string; token?: string; email?: string };
    if (origin !== new URL(s.appUrl).origin || m.type !== "atelier:token" || !m.token || !/^atx_[A-Za-z0-9_-]{20,}$/.test(m.token)) {
      sendResponse({ ok: false });
      return;
    }
    await setSettings({ token: m.token, email: m.email ?? null });
    sendResponse({ ok: true });
  })();
  return true;
});
