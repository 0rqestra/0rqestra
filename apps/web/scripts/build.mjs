// Builds the web app into apps/web/dist:
//   1. the desktop interface (apps/desktop/scripts/build-ui.mjs), copied and minified (scripts/minify.mjs),
//   2. the bridge (vite.config.mts), which runs the desktop main process and preload in the page,
//   3. index.html from the desktop's, with the bridge and the site's config loaded before the interface.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { minifyInterface } from "./minify.mjs";

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(web, "..", "..");
const desktop = path.join(root, "apps", "desktop");
const out = path.join(web, "dist");

execFileSync(process.execPath, [path.join(desktop, "scripts", "build-ui.mjs")], { cwd: desktop, stdio: "inherit" });
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(desktop, "dist", "renderer"), out, { recursive: true });
minifyInterface(path.join(out, "app.js"));
execFileSync(process.execPath, [path.join(root, "node_modules", "vite", "bin", "vite.js"), "build", "--config", path.join(web, "vite.config.mts"), "--logLevel", "warn"], { cwd: root, stdio: "inherit" });

let html = fs.readFileSync(path.join(out, "index.html"), "utf8");
// The page talks to this site only (the site forwards to the backend); live updates use the backend's
// websocket, which the site names in config.js and the server adds to connect-src.
html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/, "");
html = html.replace('<script src="app.js" defer></script>', '<script src="config.js"></script><script src="bridge.js"></script><script src="app.js" defer></script>');
if (!html.includes("bridge.js")) throw new Error("index.html changed: could not place the bridge before app.js.");
// A phone that adds the app to its home screen shows this icon, not a picture of the page. The website keeps the same
// file at /apple-touch-icon.png, where iOS looks for it on a page that names none.
fs.copyFileSync(path.join(web, "site", "apple-touch-icon.png"), path.join(out, "apple-touch-icon.png"));
// ?v=mascot: a new address for the icons, so a browser that kept the old ones (Chrome keeps favicons apart from the
// page) fetches them again.
html = html.replace('<link rel="icon" href="favicon.png" />', '<link rel="icon" href="favicon.png?v=mascot" />\n    <link rel="apple-touch-icon" href="apple-touch-icon.png?v=mascot" />');
if (!html.includes("apple-touch-icon")) throw new Error("index.html changed: could not add the home screen icon.");
fs.writeFileSync(path.join(out, "index.html"), html);
console.log("Built the Orqestra web app in apps/web/dist.");
