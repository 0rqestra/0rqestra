// The web app's start: Node-like globals, then the desktop main process (web-main.ts), then the desktop
// preload, which puts `window.orqestra` on the page. The interface (app.js, the same bundle as the desktop
// app's) loads after this script and finds everything in place, minus what only the installed app can do
// (desktop-only-api.ts).
import "./globals";
import "./web-main";
import "../../desktop/src/preload/preload";
import { withoutDesktopOnly } from "./desktop-only-api";

withoutDesktopOnly((globalThis as { orqestra?: Record<string, unknown> }).orqestra);
