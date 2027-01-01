// Pictures of a finished product for the visual check (team/visual-check.ts). The product is opened in a hidden,
// offscreen window of its own: sandboxed, no Node.js, no preload, in a dedicated in-memory session that serves only the
// product's own folder through the orqestra-preview scheme and cancels every other request (no network at all).
// Permissions are refused, new windows and navigation away are refused, each step has a time limit, and the window is
// always destroyed. Pictures are kept under the app's user data (never in the project's folder) and are only sent to
// the reviewer that looks at them. Electron is passed in, so everything here can be tested with fakes.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Attachment as Picture } from "../attachments";
import { documentTitle, IMAGE_FILE, imageRefs, imageSize, markdownToHtml, mimeOf, type DocImage } from "../docs/document";
import { safeRelativePath } from "../team/plan";
import type { CaptureProduct, CaptureRequest, CaptureResult, ShotSpec } from "../team/visual-check";
import { inside } from "../team/workspace";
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
export interface CaptureImage { isEmpty(): boolean; toJPEG(quality: number): Buffer }
export interface CaptureContents {
  on(event: string, listener: (...args: never[]) => void): unknown;
  setWindowOpenHandler(handler: () => { action: "deny" }): void;
  loadURL(url: string): Promise<void>;
  capturePage(): Promise<CaptureImage>;
  isDestroyed?(): boolean;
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
export function createProductCapture(electron: CaptureElectron, dir: string, options: { loadMs?: number; shotMs?: number; now?: () => number } = {}): CaptureProduct {
  const loadMs = options.loadMs ?? LOAD_MS;
  const shotMs = options.shotMs ?? SHOT_MS;
  const now = options.now ?? Date.now;
  // Host -> the product folder it serves (and the rendered document, for a document). Known only during its capture.
  const served = new Map<string, { root: string; page: string | null; notes: string[] }>();
  let ready: CaptureSession | null = null;
  const session = (): CaptureSession => {
    if (ready) return ready;
    const s = electron.session(CAPTURE_PARTITION);
    s.protocol.handle(PREVIEW_SCHEME, (request) => {
      const url = URL.canParse(request.url) ? new URL(request.url) : null;
      const site = url ? served.get(url.hostname) : undefined;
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
      for (const [h, site] of served) if (site.notes.length < MAX_NOTES) site.notes.push(refusedNote(details.url, h));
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
    const host = `c${crypto.randomBytes(15).toString("hex")}`;
    const site = { root, page, notes: [] as string[] };
    const s = session();
    served.set(host, site);
    fs.mkdirSync(dir, { recursive: true });
    prune();
    const url = `${PREVIEW_SCHEME}://${host}/${page !== null ? DOCUMENT_PATH : rel.split("/").map(encodeURIComponent).join("/")}`;
    const errors: string[] = [];
    const shots: Picture[] = [];
    try {
      // One window per size (desktop, phone); a later picture of the same size is taken in that window after its wait.
      const sizes = [...new Map(request.shots.map((x) => [`${x.width}x${x.height}`, x])).values()];
      for (const size of sizes) {
        const win = electron.createWindow(captureWindowOptions(request.kind, size));
        try {
          const wc = win.webContents;
          wc.setWindowOpenHandler(() => ({ action: "deny" }));
          wc.on("will-navigate", (event: { preventDefault(): void }, to: string) => { if (!requestAllowed(to, host)) event.preventDefault(); });
          wc.on("console-message", (event: { level?: string; message?: string; lineNumber?: number; sourceId?: string; frame?: { url?: string } | null }) => {
            let frameUrl: string | null;
            try { frameUrl = event.frame?.url ?? null; } catch { frameUrl = null; }
            const problem = problemFromConsole({ level: String(event.level ?? ""), message: String(event.message ?? ""), lineNumber: Number(event.lineNumber ?? 0), sourceId: String(event.sourceId ?? ""), frameUrl }, (h) => h === host);
            const text = problem ? `${problem.message}${problem.source ? ` (${problem.source}${problem.line ? `:${problem.line}` : ""})` : ""}` : null;
            if (text && !errors.includes(text) && errors.length < MAX_NOTES) errors.push(text);
          });
          wc.on("render-process-gone", () => { if (errors.length < MAX_NOTES) errors.push("The page's process stopped (it crashed or used too much memory)."); });
          await withTimeout(wc.loadURL(url), loadMs, "Loading the page");
          let waited = 0;
          for (const spec of request.shots.filter((x) => x.width === size.width && x.height === size.height).sort((a, b) => a.afterMs - b.afterMs)) {
            await pause(Math.max(0, spec.afterMs - waited));
            waited = Math.max(waited, spec.afterMs);
            const image = await withTimeout(wc.capturePage(), shotMs, "Taking the picture");
            if (image.isEmpty()) continue;
            const id = crypto.randomBytes(12).toString("hex");
            const file = path.join(dir, `${id}.jpg`);
            const data = image.toJPEG(80);
            fs.writeFileSync(file, data);
            shots.push({ id, name: `${spec.name}.jpg`, kind: "image", mediaType: "image/jpeg", size: data.length, path: file });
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
    }
    const order = new Map(request.shots.map((x, i) => [`${x.name}.jpg`, i]));
    shots.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));
    return { shots, consoleErrors: errors, failedRequests: site.notes };
  };
}
