import type { ExtMessage, SaveImagePayload } from "./lib/types";
import { qualifies } from "./lib/qualifies";

/**
 * Content script: a small "Save" button on hover over images ≥ minSize px,
 * the selection overlay for screenshots, and toasts. UI lives in a closed
 * shadow root so pages can't restyle or read it.
 */
const host = document.createElement("atelier-ui");
host.style.cssText = "all: initial; position: fixed; z-index: 2147483647; top: 0; left: 0;";
const root = host.attachShadow({ mode: "closed" });
root.innerHTML = `<style>
  .btn{position:fixed;display:none;align-items:center;gap:6px;padding:6px 10px;border:0;border-radius:6px;color:#0a0a0c;
    background:linear-gradient(180deg,#fcfdfe 0%,#dde2e9 46%,#b7bfcb 54%,#ccd2db 100%);
    font:600 12px/1 system-ui,sans-serif;cursor:pointer;box-shadow:inset 0 1px 0 rgba(255,255,255,.9),0 2px 10px rgba(0,0,0,.45)}
  .btn:hover{filter:brightness(1.08)}
  .toast{position:fixed;right:16px;bottom:16px;max-width:320px;padding:10px 14px;border-radius:6px;background:#131317;color:#f2efe8;
    border:1px solid rgba(242,239,232,.15);font:13px/1.4 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.5);display:none}
  .toast.error{border-color:#ff7a6b;color:#ffb3aa}.toast a{color:#e6bf66;margin-left:8px}
  .overlay{position:fixed;inset:0;cursor:crosshair;background:rgba(0,0,0,.25);display:none}
  .sel{position:fixed;border:2px solid #b9a3ff;background:rgba(185,163,255,.14);display:none}
  .hint{position:fixed;top:12px;left:50%;transform:translateX(-50%);padding:6px 12px;border-radius:6px;background:#131317;color:#f2efe8;
    border:1px solid rgba(242,239,232,.15);font:12px system-ui;display:none}
</style>
<button class="btn" part="btn" title="Save this image to Atelier">✦ Save</button>
<div class="toast" role="status"></div>
<div class="overlay"></div><div class="sel"></div><div class="hint">Drag to select an area · Esc to cancel</div>`;
document.documentElement.appendChild(host);

const btn = root.querySelector<HTMLButtonElement>(".btn")!;
const toastEl = root.querySelector<HTMLDivElement>(".toast")!;
const overlay = root.querySelector<HTMLDivElement>(".overlay")!;
const sel = root.querySelector<HTMLDivElement>(".sel")!;
const hint = root.querySelector<HTMLDivElement>(".hint")!;

let settings = { hoverButton: true, minSize: 150, connected: false };
chrome.runtime.sendMessage({ type: "get-settings" } satisfies ExtMessage).then((s: typeof settings) => s && (settings = s)).catch(() => undefined);
chrome.storage.onChanged.addListener((c) => {
  if (c.hoverButton) settings.hoverButton = c.hoverButton.newValue as boolean;
  if (c.minSize) settings.minSize = c.minSize.newValue as number;
  if (c.token) settings.connected = Boolean(c.token.newValue);
});

let current: HTMLImageElement | null = null;
let hideTimer: number | undefined;

function isSaveable(img: HTMLImageElement, minSize: number): boolean {
  const r = img.getBoundingClientRect();
  return qualifies({ width: r.width, height: r.height, src: img.currentSrc || img.src }, minSize);
}

function placeButton(img: HTMLImageElement) {
  const r = img.getBoundingClientRect();
  btn.style.top = `${Math.max(4, r.top + 8)}px`;
  btn.style.left = `${Math.max(4, r.right - 78)}px`;
  btn.style.display = "flex";
}

document.addEventListener(
  "mouseover",
  (e) => {
    if (!settings.hoverButton) return;
    const t = e.target;
    if (t instanceof HTMLImageElement && isSaveable(t, settings.minSize)) {
      current = t;
      window.clearTimeout(hideTimer);
      placeButton(t);
    }
  },
  { passive: true },
);
document.addEventListener(
  "mouseout",
  (e) => {
    if (e.target === current) hideTimer = window.setTimeout(() => (btn.style.display = "none"), 250);
  },
  { passive: true },
);
btn.addEventListener("mouseenter", () => window.clearTimeout(hideTimer));
btn.addEventListener("mouseleave", () => (btn.style.display = "none"));
window.addEventListener("scroll", () => (btn.style.display = "none"), { passive: true });

btn.addEventListener("click", async (e) => {
  e.preventDefault();
  e.stopPropagation();
  if (!current) return;
  const img = current;
  btn.textContent = "Saving…";
  const payload: SaveImagePayload = {
    image_url: img.currentSrc || img.src,
    page_url: location.href,
    page_title: document.title.slice(0, 500),
    alt_text: (img.alt || "").slice(0, 1000),
    natural_width: img.naturalWidth || undefined,
    natural_height: img.naturalHeight || undefined,
  };
  await chrome.runtime.sendMessage({ type: "save-image", payload } satisfies ExtMessage).catch(() => undefined);
  btn.textContent = "✦ Save";
  btn.style.display = "none";
});

function toast(tone: "ok" | "error" | "info", message: string, href?: string) {
  toastEl.className = `toast ${tone === "error" ? "error" : ""}`;
  toastEl.textContent = message;
  if (href) {
    const a = document.createElement("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Open";
    toastEl.appendChild(a);
  }
  toastEl.style.display = "block";
  window.setTimeout(() => (toastEl.style.display = "none"), 4000);
}

function startSelection() {
  overlay.style.display = "block";
  hint.style.display = "block";
  let start: { x: number; y: number } | null = null;
  const cleanup = () => {
    overlay.style.display = sel.style.display = hint.style.display = "none";
    overlay.onmousedown = overlay.onmousemove = overlay.onmouseup = null;
    document.removeEventListener("keydown", onKey, true);
  };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && cleanup();
  document.addEventListener("keydown", onKey, true);
  overlay.onmousedown = (e) => {
    start = { x: e.clientX, y: e.clientY };
    sel.style.display = "block";
  };
  overlay.onmousemove = (e) => {
    if (!start) return;
    const x = Math.min(start.x, e.clientX), y = Math.min(start.y, e.clientY);
    Object.assign(sel.style, { left: `${x}px`, top: `${y}px`, width: `${Math.abs(e.clientX - start.x)}px`, height: `${Math.abs(e.clientY - start.y)}px` });
  };
  overlay.onmouseup = (e) => {
    if (!start) return;
    const rect = { x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY), width: Math.abs(e.clientX - start.x), height: Math.abs(e.clientY - start.y), devicePixelRatio: window.devicePixelRatio };
    cleanup();
    if (rect.width < 20 || rect.height < 20) return toast("info", "Selection too small");
    // Wait a frame so the overlay is gone before the tab is captured.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void chrome.runtime.sendMessage({ type: "capture-selection", rect, page_url: location.href, page_title: document.title.slice(0, 500) } satisfies ExtMessage);
    }));
  };
}

chrome.runtime.onMessage.addListener((msg: ExtMessage) => {
  if (msg.type === "toast") toast(msg.tone, msg.message, msg.href);
  if (msg.type === "start-selection") startSelection();
});
