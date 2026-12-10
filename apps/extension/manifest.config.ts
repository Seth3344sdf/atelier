import { defineManifest } from "@crxjs/vite-plugin";
import pkg from "./package.json" with { type: "json" };

/**
 * APP_URL is baked in at build time (VITE_APP_URL) and can be changed in
 * Options; the extension only ever talks to that origin with a scoped token.
 */
const APP_URL = (process.env.VITE_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const appOrigin = new URL(APP_URL).origin;

export default defineManifest({
  manifest_version: 3,
  name: "Atelier — Save to your brand library",
  short_name: "Atelier",
  version: pkg.version,
  description: "Save images you find, one at a time, into your private Atelier workspace.",
  icons: { 16: "icons/icon16.png", 48: "icons/icon48.png", 128: "icons/icon128.png" },
  action: { default_popup: "src/popup/index.html", default_title: "Atelier" },
  options_page: "src/options/index.html",
  background: { service_worker: "src/background.ts", type: "module" },
  content_scripts: [{ matches: ["http://*/*", "https://*/*"], js: ["src/content.ts"], run_at: "document_idle" }],
  // activeTab: captureVisibleTab after a user gesture (context menu / popup). No cookies, no history, no tabs list.
  permissions: ["contextMenus", "storage", "activeTab"],
  host_permissions: [`${appOrigin}/*`],
  optional_host_permissions: ["https://*/*", "http://localhost/*"],
  externally_connectable: { matches: [`${appOrigin}/*`] },
  commands: {
    "screenshot-selection": { suggested_key: { default: "Alt+Shift+S" }, description: "Save a screenshot of a selection" },
  },
});
