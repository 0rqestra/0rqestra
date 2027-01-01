// Pictures of a finished product for the visual check (team/visual-check.ts). The product is opened in a hidden,
// offscreen window of its own: sandboxed, no Node.js, no preload, in a dedicated in-memory session that serves only the
// product's own folder through the orqestra-preview scheme and cancels every other request (no network at all).
// Permissions are refused, new windows and navigation away are refused, each step has a time limit, and the window is
// always destroyed. Pictures are kept under the app's user data (never in the project's folder) and are only sent to
// the reviewer that looks at them. Electron is passed in, so everything here can be tested with fakes.
//
// An app (kind "app": a package.json script, preview/run-spec.ts) is started in the app's own locked sandbox (main/sandbox:
// a container with no keys, on a copy of the folder), shown through the same scheme with its requests passed to the
// container's loopback port (app-proxy.ts, as the preview does), and stopped afterwards. The window itself still reaches
// nothing but its own host. After the pictures, an interaction probe presses keys, clicks and compares frames.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Attachment as Picture } from "../attachments";
import { documentTitle, IMAGE_FILE, imageRefs, imageSize, markdownToHtml, mimeOf, type DocImage } from "../docs/document";
import { safeRelativePath } from "../team/plan";
import type { CaptureProduct, CaptureRequest, CaptureResult, InteractionProbe, ShotSpec } from "../team/visual-check";
import { inside } from "../team/workspace";
import { proxyToApp } from "./app-proxy";
import { PICKER_PATH, PICKER_SCRIPT } from "./picker";
import { problemFromConsole } from "./problems";
import { PREVIEW_HEADERS, PREVIEW_SCHEME, resolvePreview } from "./products";

// The in-memory session every capture uses (no "persist:" prefix: nothing is written to disk); cleared after each one.
export const CAPTURE_PARTITION = "orqestra-product-check";
// Time limits: loading the page, and taking one picture.
export const LOAD_MS = 8000;
export const SHOT_MS = 8000;
// Pictures older than this are removed from the folder when a new capture starts.
export const KEEP_MS = 24 * 60 * 60 * 1000;
export const DOCUMENT_PATH = "__orqestra-document.html";
const MAX_NOTES = 20;

// The narrow part of Electron used here (BrowserWindow, its webContents and session), so tests can pass fakes.
// toBitmap and getSize (raw BGRA pixels) let the probe compare frames; without them it measures what it can.
export interface CaptureImage { isEmpty(): boolean; toJPEG(quality: number): Buffer; toBitmap?(): Buffer; getSize?(): { width: number; height: number } }
export type CaptureInput =
  | { type: "keyDown" | "keyUp" | "char"; keyCode: string }
  | { type: "mouseDown" | "mouseUp" | "mouseMove"; x: number; y: number; button?: "left"; clickCount?: number };
export interface CaptureContents {
  on(event: string, listener: (...args: never[]) => void): unknown;
  setWindowOpenHandler(handler: () => { action: "deny" }): void;
  loadURL(url: string): Promise<void>;
  capturePage(): Promise<CaptureImage>;
  isDestroyed?(): boolean;
  // For the interaction probe: runs the app's own fixed measuring script in the page, and sends input as a person would.
  executeJavaScript?(code: string): Promise<unknown>;
  sendInputEvent?(event: CaptureInput): void;
  focus?(): void;
}
export interface CaptureWindow { webContents: CaptureContents; destroy(): void; isDestroyed(): boolean }
export interface CaptureSession {
  protocol: { handle(scheme: string, handler: (request: Request) => Response | Promise<Response>): void };
  webRequest: { onBeforeRequest(listener: (details: { url: string }, callback: (response: { cancel: boolean }) => void) => void): void };
  setPermissionRequestHandler(handler: (contents: unknown, permission: string, callback: (granted: boolean) => void) => void): void;
  setPermissionCheckHandler(handler: () => boolean): void;
  on(event: "will-download", listener: (event: { preventDefault(): void }) => void): unknown;
  clearStorageData(): Promise<void>;
}
export interface CaptureElectron {
  createWindow(options: ReturnType<typeof captureWindowOptions>): CaptureWindow;
  session(partition: string): CaptureSession;
}

// The part of the app's sandbox (main/sandbox/sandbox.ts Sandbox) the capture uses to start an app and stop it again.
export interface CaptureApps {
  dockerState(): Promise<{ state: string; message: string | null }>;
  start(projectId: string, product: { id: string; folder: string }, workspace: string, scripts?: string[]): Promise<{ state: string; message: string | null; port: number | null; log: string[] }>;
  stop(projectId: string, productId: string): Promise<void>;
}
// The sandbox the desktop app made (main.ts sets it once it exists); captures made before then find it when they run.
let appSandbox: CaptureApps | null = null;
export function useCaptureSandbox(apps: CaptureApps | null): void {
  appSandbox = apps;
}
// The sandbox entry a visual check uses: its own container and copy, so an app the person runs in the preview is untouched.
export const checkProductId = (productId: string) => `${productId.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 60) || "root"}-visual-check`;
// Lines a dev server's live reload writes when its socket is refused (the capture allows no sockets): not the product's problem.
const LIVE_RELOAD = /\[vite\]|\[hmr\]|\[webpack-dev-server\]|\[wds\]|websocket connection to .* failed/i;

// The window's settings: hidden, offscreen, sandboxed, isolated, no Node.js and no preload, in the capture session.
// A document is a page the app made from Markdown: it needs no scripts at all.
export function captureWindowOptions(kind: CaptureRequest["kind"], shot: Pick<ShotSpec, "width" | "height">) {
  return {
    show: false,
    width: shot.width,
    height: shot.height,
    useContentSize: true,
    frame: false,
    skipTaskbar: true,
    focusable: false,
    backgroundColor: "#ffffff",
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      javascript: kind !== "document",
      spellcheck: false,
      partition: CAPTURE_PARTITION,
      backgroundThrottling: false,
    },
  };
}

// Whether a request from the page may load: only the product's own host on the preview scheme, and inline data.
export function requestAllowed(url: string, host: string): boolean {
  if (url.startsWith("data:") || url.startsWith("blob:") || url === "about:blank") return true;
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.protocol === `${PREVIEW_SCHEME}:` && parsed.hostname === host;
}

// A request that was refused, in words for the reviewer (the address only, cut short).
export function refusedNote(url: string, host: string): string {
  const shown = url.startsWith(`${PREVIEW_SCHEME}://${host}/`) ? url.slice(`${PREVIEW_SCHEME}://${host}/`.length) : url;
  return `${shown.length > 200 ? `${shown.slice(0, 199)}…` : shown} (blocked: the preview allows only the product's own files)`;
}

export class TimedOut extends Error {}
export function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TimedOut(`${what} took longer than ${Math.round(ms / 1000)} seconds`)), ms); });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// The pictures a Markdown document shows, read only from inside the product's folder.
function documentImages(root: string, entryDir: string, md: string): Map<string, DocImage> {
  const images = new Map<string, DocImage>();
  for (const src of imageRefs(md)) {
    const rel = safeRelativePath(path.posix.normalize(path.posix.join(entryDir, src)));
    if (!rel || !IMAGE_FILE.test(rel)) continue;
    try {
      const file = inside(root, rel);
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.size > 5_000_000) continue;
      const data = fs.readFileSync(file);
      images.set(src, { mime: mimeOf(file), data, ...(imageSize(data) ?? { width: 800, height: 500 }) });
    } catch {
      /* not there: the document shows it as missing */
    }
  }
  return images;
}

// The capture the desktop app gives team runs. dir: where pictures are kept (under the app's user data).
export function createProductCapture(electron: CaptureElectron, dir: string, options: { loadMs?: number; shotMs?: number; now?: () => number; apps?: CaptureApps | null; probe?: ProbeTiming } = {}): CaptureProduct {
  const loadMs = options.loadMs ?? LOAD_MS;
  const shotMs = options.shotMs ?? SHOT_MS;
  const now = options.now ?? Date.now;
  // Host -> the product folder it serves (and the rendered document, for a document), or the port of the app it passes
  // requests to. Known only during its capture.
  const served = new Map<string, { root: string; page: string | null; notes: string[]; port?: number }>();
  let ready: CaptureSession | null = null;
  const session = (): CaptureSession => {
    if (ready) return ready;
    const s = electron.session(CAPTURE_PARTITION);
    s.protocol.handle(PREVIEW_SCHEME, (request) => {
      const url = URL.canParse(request.url) ? new URL(request.url) : null;
      const site = url ? served.get(url.hostname) : undefined;
      // A running app gets its own requests (any method), passed to its container's port as in the preview.
      if (url && site?.port) {
        if (url.pathname === `/${PICKER_PATH}`) return new Response(request.method === "HEAD" ? null : PICKER_SCRIPT, { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/javascript; charset=utf-8" } });
        return proxyToApp(request, site.port);
      }
      if (!url || !site || (request.method !== "GET" && request.method !== "HEAD")) return new Response("Not allowed", { status: 405, headers: PREVIEW_HEADERS });
      if (site.page !== null && url.pathname === `/${DOCUMENT_PATH}`) return new Response(request.method === "HEAD" ? null : site.page, { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/html; charset=utf-8" } });
      const answer = resolvePreview(request.url, (h) => (h === url.hostname ? site.root : null));
      if (answer.status !== 200) {
        // The browser asks for a favicon by itself: its absence is no problem of the product.
        if (site.notes.length < MAX_NOTES && url.pathname !== "/favicon.ico") site.notes.push(`${decodeURIComponent(url.pathname).replace(/^\/+/, "")} (${answer.status === 404 ? "not found in the product's folder" : answer.reason})`);
        return new Response(answer.reason, { status: answer.status, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
      }
      return new Response(request.method === "HEAD" ? null : fs.readFileSync(answer.file), { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": answer.type } });
    });
    s.webRequest.onBeforeRequest((details, callback) => {
      if ([...served.keys()].some((h) => requestAllowed(details.url, h))) return callback({ cancel: false });
      // A refused request is noted for every capture running (normally one): the page that made it cannot be told apart here.
      // An app's dev server asking for its live-reload socket on its own host is not the product's problem.
      const socket = /^wss?:/i.test(details.url) && URL.canParse(details.url) && served.get(new URL(details.url).hostname)?.port;
      if (!socket) for (const [h, site] of served) if (site.notes.length < MAX_NOTES) site.notes.push(refusedNote(details.url, h));
      callback({ cancel: true });
    });
    s.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    s.setPermissionCheckHandler(() => false);
    s.on("will-download", (event) => event.preventDefault());
    ready = s;
    return s;
  };

  const prune = () => {
    try {
      for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        if (now() - fs.statSync(file).mtimeMs > KEEP_MS) fs.rmSync(file, { force: true });
      }
    } catch {
      /* no folder yet */
    }
  };

  return async (request: CaptureRequest): Promise<CaptureResult | null> => {
    const folder = request.folder ? safeRelativePath(request.folder) : "";
    const entry = safeRelativePath(request.entry);
    if (folder === null || !entry || (folder && !entry.toLowerCase().startsWith(`${folder.toLowerCase()}/`))) return null;
    const root = folder ? inside(request.workspace, folder) : request.workspace;
    const rel = folder ? entry.slice(folder.length + 1) : entry;
    let page: string | null = null;
    if (request.kind === "document") {
      const md = fs.readFileSync(inside(root, rel), "utf8");
      page = markdownToHtml(md, documentTitle(md, path.posix.basename(rel, ".md")), documentImages(root, path.posix.dirname(rel), md));
    }
    // An app is started in the sandbox first; it is stopped again however the capture ends.
    let app: { apps: CaptureApps; projectId: string; productId: string; port: number } | null = null;
    if (request.kind === "app") {
      const started = await startApp(options.apps === undefined ? appSandbox : options.apps, request, folder);
      if ("result" in started) return started.result;
      app = started;
    }
    const host = `c${crypto.randomBytes(15).toString("hex")}`;
    const site = { root, page, notes: [] as string[], ...(app ? { port: app.port } : {}) };
    const s = session();
    served.set(host, site);
    fs.mkdirSync(dir, { recursive: true });
    prune();
    const url = `${PREVIEW_SCHEME}://${host}/${app ? "" : page !== null ? DOCUMENT_PATH : rel.split("/").map(encodeURIComponent).join("/")}`;
    const errors: string[] = [];
    const shots: Picture[] = [];
    let probe: InteractionProbe | null = null;
    const keep = (image: CaptureImage, name: string) => {
      const id = crypto.randomBytes(12).toString("hex");
      const file = path.join(dir, `${id}.jpg`);
      const data = image.toJPEG(80);
      fs.writeFileSync(file, data);
      shots.push({ id, name: `${name}.jpg`, kind: "image", mediaType: "image/jpeg", size: data.length, path: file });
    };
    try {
      // One window per size (desktop, phone); a later picture of the same size is taken in that window after its wait.
      const sizes = [...new Map(request.shots.map((x) => [`${x.width}x${x.height}`, x])).values()];
      for (const [index, size] of sizes.entries()) {
        const win = electron.createWindow(captureWindowOptions(request.kind, size));
        try {
          const wc = win.webContents;
          wc.setWindowOpenHandler(() => ({ action: "deny" }));
          wc.on("will-navigate", (event: { preventDefault(): void }, to: string) => { if (!requestAllowed(to, host)) event.preventDefault(); });
          wc.on("console-message", (event: { level?: string; message?: string; lineNumber?: number; sourceId?: string; frame?: { url?: string } | null }) => {
            let frameUrl: string | null;
            try { frameUrl = event.frame?.url ?? null; } catch { frameUrl = null; }
            if (app && LIVE_RELOAD.test(String(event.message ?? ""))) return;
            const problem = problemFromConsole({ level: String(event.level ?? ""), message: String(event.message ?? ""), lineNumber: Number(event.lineNumber ?? 0), sourceId: String(event.sourceId ?? ""), frameUrl }, (h) => h === host);
            const text = problem ? `${problem.message}${problem.source ? ` (${problem.source}${problem.line ? `:${problem.line}` : ""})` : ""}` : null;
            if (text && !errors.includes(text) && errors.length < MAX_NOTES) errors.push(text);
          });
          wc.on("render-process-gone", () => { if (errors.length < MAX_NOTES) errors.push("The page's process stopped (it crashed or used too much memory)."); });
          await withTimeout(wc.loadURL(url), loadMs, "Loading the page");
          let waited = 0;
          let last: CaptureImage | null = null;
          for (const spec of request.shots.filter((x) => x.width === size.width && x.height === size.height).sort((a, b) => a.afterMs - b.afterMs)) {
            await pause(Math.max(0, spec.afterMs - waited));
            waited = Math.max(waited, spec.afterMs);
            const image = await withTimeout(wc.capturePage(), shotMs, "Taking the picture");
            if (image.isEmpty()) continue;
            last = image;
            keep(image, spec.name);
          }
          // The probe runs once, in the first (desktop) window, after its pictures.
          if (index === 0 && request.probe && request.kind !== "document") {
            probe = await probeInteraction(wc, { first: last, errors, keep, shotMs, size, timing: options.probe ?? PROBE_TIMING });
          }
        } catch (error) {
          // A page that does not load or answer in time: what was taken is kept, and the reason goes to the reviewer.
          if (errors.length < MAX_NOTES) errors.push(`The app could not finish showing the page at ${size.width}×${size.height}: ${(error as Error).message}`);
        } finally {
          if (!win.isDestroyed()) win.destroy();
        }
      }
    } finally {
      served.delete(host);
      await s.clearStorageData().catch(() => undefined);
      if (app) await app.apps.stop(app.projectId, app.productId).catch(() => undefined);
    }
    const order = new Map(request.shots.map((x, i) => [`${x.name}.jpg`, i]));
    shots.sort((a, b) => (order.get(a.name) ?? request.shots.length) - (order.get(b.name) ?? request.shots.length));
    return { shots, consoleErrors: errors, failedRequests: site.notes, ...(probe ? { probe } : {}) };
  };
}

// Starts an app for a capture in the sandbox, or says why it cannot be shown: no sandbox or no Docker (outside the product),
// or an app that did not install or start (the product's problem, with the end of its log).
async function startApp(apps: CaptureApps | null, request: CaptureRequest, folder: string): Promise<{ apps: CaptureApps; projectId: string; productId: string; port: number } | { result: CaptureResult }> {
  const none = { shots: [], consoleErrors: [], failedRequests: [] };
  if (!apps) return { result: { ...none, unavailable: "this copy of Orqestra has no sandbox to start apps in (only the desktop app with Docker has one)" } };
  if (!request.script) return { result: { ...none, unavailable: "nothing says which script starts it" } };
  const docker = await apps.dockerState().catch((error: Error) => ({ state: "not_running", message: error.message }));
  if (docker.state !== "ready") return { result: { ...none, unavailable: `an app is started in a locked Docker container to be looked at, and Docker is not ready here: ${docker.message ?? "Docker is not available."}` } };
  const projectId = request.projectId && /^[A-Za-z0-9_-]{1,100}$/.test(request.projectId) ? request.projectId : "visual-check";
  const productId = checkProductId(request.productId ?? (folder || "root"));
  const status = await apps.start(projectId, { id: productId, folder }, request.workspace, [request.script]);
  if (status.state === "running" && status.port) return { apps, projectId, productId, port: status.port };
  await apps.stop(projectId, productId).catch(() => undefined);
  const log = status.log.slice(-12).map((l) => l.slice(0, 200)).join("\n");
  return { result: { ...none, startFailure: `${status.message ?? `It ended as ${status.state}.`}${log ? `\nThe end of its log:\n${log}` : ""}` } };
}

// ---- The interaction probe ----

export interface ProbeTiming { idleMs: number; afterClickMs: number; holdMs: number; fpsMs: number }
export const PROBE_TIMING: ProbeTiming = { idleMs: 700, afterClickMs: 500, holdMs: 350, fpsMs: 1000 };
// The keys held one after another: arrows and WASD, each for holdMs.
export const HELD_KEYS = ["Up", "Right", "W", "D", "Left", "A", "Down", "S"];
// Share of sampled pixels that must change for "changed": small enough for a moving player, large enough to ignore noise.
export const CHANGE_THRESHOLD = 0.004;
// A page that changes more than this by itself: its reaction to input cannot be told apart from the frames.
export const BUSY_PAGE = 0.35;

// The fixed script the app runs in the page: is there a canvas, and where is the most prominent thing to click (the biggest
// visible button or link, else the middle of the biggest canvas). It reads the page and returns plain data; it changes nothing.
export const FACTS_SCRIPT = `(() => {
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 4 && r.height > 4 && s.visibility !== "hidden" && s.display !== "none" && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth ? r : null; };
  const clickable = [...document.querySelectorAll('button, a[href], [role="button"], input[type="button"], input[type="submit"]')].filter((el) => !el.disabled).map((el) => ({ el, r: visible(el) })).filter((x) => x.r).sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
  const canvases = [...document.querySelectorAll("canvas")].map((el) => ({ el, r: visible(el) })).filter((x) => x.r).sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height);
  const pick = clickable ?? canvases[0] ?? null;
  const label = clickable ? ((clickable.el.innerText || clickable.el.value || clickable.el.getAttribute("aria-label") || "").trim().replace(/\\s+/g, " ").slice(0, 40)) : "";
  return { canvas: canvases.length > 0, target: pick ? { x: Math.round(pick.r.left + pick.r.width / 2), y: Math.round(pick.r.top + pick.r.height / 2), what: clickable ? (clickable.el.tagName === "A" ? "link" : "button") : "canvas", label } : null };
})()`;
// Animation frames the page gets in about a second (requestAnimationFrame), as frames per second.
export const fpsScript = (ms: number) => `new Promise((done) => { let n = 0; const t0 = performance.now(); const step = () => { n += 1; const t = performance.now() - t0; if (t < ${ms}) requestAnimationFrame(step); else done(Math.round((n * 1000) / t)); }; requestAnimationFrame(step); setTimeout(() => done(null), ${ms * 3}); })`;

const SAMPLES = 4000;
// Share of sampled pixels that differ clearly between two frames of the same size (raw BGRA from toBitmap).
export function frameChange(a: Buffer | null, b: Buffer | null): number | null {
  if (!a || !b || a.length !== b.length || a.length < 4) return null;
  const pixels = Math.floor(a.length / 4);
  const stride = Math.max(1, Math.floor(pixels / SAMPLES));
  let changed = 0;
  let seen = 0;
  for (let i = 0; i < pixels; i += stride) {
    const o = i * 4;
    seen += 1;
    if (Math.abs(a[o]! - b[o]!) + Math.abs(a[o + 1]! - b[o + 1]!) + Math.abs(a[o + 2]! - b[o + 2]!) > 48) changed += 1;
  }
  return seen ? changed / seen : null;
}

// A frame of one flat colour (almost every sampled pixel the same as the first, within a little noise): nothing was drawn.
export function blankFrame(bitmap: Buffer | null): boolean | null {
  if (!bitmap || bitmap.length < 4) return null;
  const pixels = Math.floor(bitmap.length / 4);
  const stride = Math.max(1, Math.floor(pixels / SAMPLES));
  let same = 0;
  let seen = 0;
  for (let i = 0; i < pixels; i += stride) {
    const o = i * 4;
    seen += 1;
    if (Math.abs(bitmap[o]! - bitmap[0]!) + Math.abs(bitmap[o + 1]! - bitmap[1]!) + Math.abs(bitmap[o + 2]! - bitmap[2]!) <= 12) same += 1;
  }
  return same / seen > 0.995;
}

const bitmapOf = (image: CaptureImage | null): Buffer | null => {
  try { return image && !image.isEmpty() && image.toBitmap ? image.toBitmap() : null; } catch { return null; }
};

// Exercises a loaded page the way a first-time visitor would, and measures what happened. Never throws: a step that fails
// or takes too long is left out of the result.
export async function probeInteraction(wc: CaptureContents, o: { first: CaptureImage | null; errors: string[]; keep: (image: CaptureImage, name: string) => void; shotMs: number; size: { width: number; height: number }; timing?: ProbeTiming }): Promise<InteractionProbe> {
  const t = o.timing ?? PROBE_TIMING;
  const frame = async (): Promise<CaptureImage | null> => { try { return await withTimeout(wc.capturePage(), o.shotMs, "Taking a frame"); } catch { return null; } };
  const run = async <T>(code: string, ms: number): Promise<T | null> => { try { return wc.executeJavaScript ? ((await withTimeout(wc.executeJavaScript(code), ms, "Measuring the page")) as T) : null; } catch { return null; } };
  const send = (event: CaptureInput) => { try { wc.sendInputEvent?.(event); } catch { /* the window is gone: the frames say so */ } };
  const before = o.first ?? (await frame());
  await pause(t.idleMs);
  const idle = await frame();
  const changedWithoutInput = frameChange(bitmapOf(before), bitmapOf(idle));
  const facts = await run<{ canvas?: boolean; target?: { x: number; y: number; what: string; label: string } | null }>(FACTS_SCRIPT, o.shotMs);
  const canvas = Boolean(facts?.canvas);
  const fps = canvas ? await run<number | null>(fpsScript(t.fpsMs), t.fpsMs * 3 + 1000) : null;
  const errorsBefore = o.errors.length;
  const actions: string[] = [];
  const frames: string[] = [];
  const canSend = typeof wc.sendInputEvent === "function";
  if (canSend) {
    try { wc.focus?.(); } catch { /* not focusable: input may still arrive */ }
    for (const key of ["Return", "Space"]) { send({ type: "keyDown", keyCode: key }); send({ type: "keyUp", keyCode: key }); }
    actions.push("pressed Enter and Space");
    const target = facts?.target;
    if (target && target.x >= 0 && target.y >= 0 && target.x <= o.size.width && target.y <= o.size.height) {
      send({ type: "mouseMove", x: target.x, y: target.y });
      send({ type: "mouseDown", x: target.x, y: target.y, button: "left", clickCount: 1 });
      send({ type: "mouseUp", x: target.x, y: target.y, button: "left", clickCount: 1 });
      actions.push(target.what === "canvas" ? "clicked the middle of the canvas" : `clicked the ${target.what}${target.label ? ` "${target.label}"` : ""}`);
    }
  }
  await pause(t.afterClickMs);
  const clicked = await frame();
  if (clicked && !clicked.isEmpty() && canSend) { o.keep(clicked, "after-click"); frames.push("after-click.jpg"); }
  if (canSend) {
    for (const key of HELD_KEYS) {
      send({ type: "keyDown", keyCode: key });
      await pause(t.holdMs);
      send({ type: "keyUp", keyCode: key });
    }
    actions.push(`held the arrow keys and W, A, S, D for about ${Math.round((HELD_KEYS.length * t.holdMs) / 1000)} seconds`);
  }
  const held = await frame();
  if (held && !held.isEmpty() && canSend) { o.keep(held, "after-keys"); frames.push("after-keys.jpg"); }
  const afterClick = frameChange(bitmapOf(idle), bitmapOf(clicked));
  const afterKeys = frameChange(bitmapOf(clicked), bitmapOf(held));
  const changedAfterInput = afterClick === null && afterKeys === null ? null : Math.max(afterClick ?? 0, afterKeys ?? 0);
  const respondsToInput = !canSend || changedAfterInput === null || changedWithoutInput === null || changedWithoutInput > BUSY_PAGE ? null : changedAfterInput > changedWithoutInput + CHANGE_THRESHOLD;
  return { blank: blankFrame(bitmapOf(idle) ?? bitmapOf(before)), canvas, fps: typeof fps === "number" && Number.isFinite(fps) ? fps : null, changedWithoutInput, changedAfterInput, respondsToInput, actions, errorsAfterInput: o.errors.slice(errorsBefore), frames };
}
