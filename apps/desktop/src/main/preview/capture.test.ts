import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CAPTURE_PARTITION, captureWindowOptions, createProductCapture, DOCUMENT_PATH, refusedNote, requestAllowed, TimedOut, withTimeout, type CaptureElectron, type CaptureSession, type CaptureWindow } from "./capture.js";
import type { ShotSpec } from "../team/visual-check.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);

describe("the capture window", () => {
  it("is hidden, offscreen, sandboxed and isolated, with no Node.js and no preload, in the capture session", () => {
    const o = captureWindowOptions("web", { width: 390, height: 844 });
    expect(o).toMatchObject({ show: false, width: 390, height: 844 });
    expect(o.webPreferences).toMatchObject({ offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webviewTag: false, javascript: true, partition: CAPTURE_PARTITION });
    expect("preload" in o.webPreferences).toBe(false);
    expect(CAPTURE_PARTITION.startsWith("persist:")).toBe(false);
  });

  it("runs no scripts for a document", () => {
    expect(captureWindowOptions("document", { width: 1280, height: 800 }).webPreferences.javascript).toBe(false);
  });

  it("lets only the product's own host and inline data load", () => {
    expect(requestAllowed("orqestra-preview://cabc/index.html", "cabc")).toBe(true);
    expect(requestAllowed("data:image/png;base64,AA", "cabc")).toBe(true);
    expect(requestAllowed("orqestra-preview://pother/index.html", "cabc")).toBe(false);
    expect(requestAllowed("https://cdn.example.com/lib.js", "cabc")).toBe(false);
    expect(requestAllowed("file:///etc/passwd", "cabc")).toBe(false);
    expect(refusedNote("https://cdn.example.com/lib.js", "cabc")).toBe("https://cdn.example.com/lib.js (blocked: the preview allows only the product's own files)");
  });

  it("gives up on a step that takes too long", async () => {
    await expect(withTimeout(new Promise(() => undefined), 10, "Loading the page")).rejects.toBeInstanceOf(TimedOut);
    await expect(withTimeout(Promise.resolve(7), 1000, "x")).resolves.toBe(7);
  });
});

// A fake Electron: the window "loads" a page by asking the capture session's handlers, as the browser would.
let dir: string;
let workspace: string;
let shotsDir: string;
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-capture-")));
  workspace = path.join(dir, "workspace");
  shotsDir = path.join(dir, "userData", "product-checks");
  fs.mkdirSync(path.join(workspace, "shop"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "shop", "index.html"), "<h1>Shop</h1>");
  fs.writeFileSync(path.join(workspace, "secret.txt"), "not part of the product");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function fakeElectron(page: (load: { url: string; fetch: (url: string) => Promise<Response>; request: (url: string) => boolean; log: (message: string, level?: string) => void }) => Promise<void>) {
  let handler: ((request: Request) => Response | Promise<Response>) | null = null;
  let filter: ((details: { url: string }, cb: (r: { cancel: boolean }) => void) => void) | null = null;
  const state = { windows: [] as { options: ReturnType<typeof captureWindowOptions>; destroyed: boolean; urls: string[] }[], permission: null as boolean | null, check: null as boolean | null, cleared: 0, partitions: [] as string[] };
  const session: CaptureSession = {
    protocol: { handle: (_scheme, h) => { handler = h; } },
    webRequest: { onBeforeRequest: (l) => { filter = l; } },
    setPermissionRequestHandler: (h) => h(null, "camera", (granted) => { state.permission = granted; }),
    setPermissionCheckHandler: (h) => { state.check = h(); },
    on: () => undefined,
    clearStorageData: async () => { state.cleared += 1; },
  };
  const electron: CaptureElectron = {
    session: (partition) => { state.partitions.push(partition); return session; },
    createWindow: (options) => {
      const record = { options, destroyed: false, urls: [] as string[] };
      state.windows.push(record);
      const listeners = new Map<string, ((...args: never[]) => void)[]>();
      const win: CaptureWindow = {
        destroy: () => { record.destroyed = true; },
        isDestroyed: () => record.destroyed,
        webContents: {
          on: (event, listener) => { listeners.set(event, [...(listeners.get(event) ?? []), listener]); },
          setWindowOpenHandler: () => undefined,
          loadURL: async (url) => {
            record.urls.push(url);
            const request = (u: string) => { let cancel = true; filter!({ url: u }, (r) => { cancel = r.cancel; }); return !cancel; };
            const fetch = async (u: string) => (request(u) ? handler!(new Request(u)) : new Response(null, { status: 499 }));
            const log = (message: string, level = "error") => { for (const l of listeners.get("console-message") ?? []) (l as (e: unknown) => void)({ level, message, lineNumber: 3, sourceId: url, frame: { url } }); };
            await page({ url, fetch, request, log });
          },
          capturePage: async () => ({ isEmpty: () => false, toJPEG: () => JPEG }),
        },
      };
      return win;
    },
  };
  return { electron, state };
}

const shots: ShotSpec[] = [
  { name: "desktop", width: 1280, height: 800, afterMs: 0, what: "" },
  { name: "phone", width: 390, height: 844, afterMs: 0, what: "" },
  { name: "desktop-later", width: 1280, height: 800, afterMs: 5, what: "" },
];

describe("capturing a product", () => {
  it("serves only the product's folder, blocks the network, collects errors and keeps the pictures under user data", async () => {
    const seen: { status: number; body: string }[] = [];
    const { electron, state } = fakeElectron(async ({ url, fetch, request, log }) => {
      const main = await fetch(url);
      seen.push({ status: main.status, body: await main.text() });
      const outside = await fetch(url.replace(/\/[^/]*$/, "/%2e%2e/secret.txt"));
      seen.push({ status: outside.status, body: await outside.text() });
      request("https://cdn.example.com/lib.js");
      log("Uncaught TypeError: cart is undefined");
      log("just a note", "info");
    });
    const capture = createProductCapture(electron, shotsDir);
    const result = await capture({ workspace, folder: "shop", entry: "shop/index.html", kind: "web", shots });
    expect(seen[0]).toEqual({ status: 200, body: "<h1>Shop</h1>" });
    expect(seen[1]!.status).not.toBe(200);
    expect(seen[1]!.body).not.toContain("not part of the product");
    expect(result!.failedRequests).toContain("https://cdn.example.com/lib.js (blocked: the preview allows only the product's own files)");
    expect(result!.consoleErrors).toEqual([expect.stringContaining("Uncaught TypeError: cart is undefined")]);
    expect(result!.shots.map((s) => s.name)).toEqual(["desktop.jpg", "phone.jpg", "desktop-later.jpg"]);
    for (const s of result!.shots) {
      expect(s.path.startsWith(shotsDir)).toBe(true);
      expect(fs.readFileSync(s.path)).toEqual(JPEG);
      expect(s.id).toMatch(/^[0-9a-f]{24}$/);
    }
    expect(fs.readdirSync(path.join(workspace, "shop"))).toEqual(["index.html"]);
    // One window per size, each destroyed; permissions refused; storage cleared.
    expect(state.windows.map((w) => [w.options.width, w.options.height, w.destroyed])).toEqual([[1280, 800, true], [390, 844, true]]);
    expect(state.partitions).toEqual([CAPTURE_PARTITION]);
    expect(state.permission).toBe(false);
    expect(state.check).toBe(false);
    expect(state.cleared).toBe(1);
  });

  it("refuses a request for another host once the capture ended", async () => {
    let later: ((url: string) => Promise<Response>) | null = null;
    let first = "";
    const { electron } = fakeElectron(async ({ url, fetch }) => { first = url; later = fetch; });
    await createProductCapture(electron, shotsDir)({ workspace, folder: "shop", entry: "shop/index.html", kind: "web", shots: shots.slice(0, 1) });
    expect((await later!(first)).status).not.toBe(200);
  });

  it("gives up on a page that does not load in time, says so, and still destroys the window", async () => {
    const { electron, state } = fakeElectron(() => new Promise(() => undefined));
    const result = await createProductCapture(electron, shotsDir, { loadMs: 10 })({ workspace, folder: "shop", entry: "shop/index.html", kind: "web", shots: shots.slice(0, 2) });
    expect(result!.shots).toEqual([]);
    expect(result!.consoleErrors[0]).toMatch(/could not finish showing the page at 1280×800: Loading the page took longer/);
    expect(state.windows.every((w) => w.destroyed)).toBe(true);
  });

  it("shows a Markdown document as a page the app renders, without scripts", async () => {
    fs.mkdirSync(path.join(workspace, "report"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "report", "report.md"), "# Quarterly report\n\nSales grew.\n");
    let body = "";
    const { electron, state } = fakeElectron(async ({ url, fetch }) => { body = await (await fetch(url)).text(); });
    const result = await createProductCapture(electron, shotsDir)({ workspace, folder: "report", entry: "report/report.md", kind: "document", shots: shots.slice(0, 1) });
    expect(state.windows[0]!.urls[0]).toMatch(new RegExp(`/${DOCUMENT_PATH}$`));
    expect(state.windows[0]!.options.webPreferences.javascript).toBe(false);
    expect(body).toContain("Quarterly report");
    expect(body).toContain("Sales grew.");
    expect(result!.shots).toHaveLength(1);
  });

  it("refuses an entry outside the product's folder", async () => {
    const { electron, state } = fakeElectron(async () => undefined);
    expect(await createProductCapture(electron, shotsDir)({ workspace, folder: "shop", entry: "secret.txt", kind: "web", shots })).toBeNull();
    expect(await createProductCapture(electron, shotsDir)({ workspace, folder: "shop", entry: "shop/../secret.txt", kind: "web", shots })).toBeNull();
    expect(state.windows).toHaveLength(0);
  });
});
