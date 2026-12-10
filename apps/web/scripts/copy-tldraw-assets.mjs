// Self-host tldraw's fonts, icons and translations (no runtime CDN dependency).
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const src = dirname(require.resolve("@tldraw/assets/package.json"));
const dest = join(process.cwd(), "public", "tldraw-assets");
mkdirSync(dest, { recursive: true });
for (const dir of ["fonts", "icons", "translations", "embed-icons"]) {
  if (existsSync(join(src, dir))) cpSync(join(src, dir), join(dest, dir), { recursive: true });
}
console.log("tldraw assets copied to public/tldraw-assets");
