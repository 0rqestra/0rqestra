import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import { blankFrame, CAPTURE_PARTITION, captureWindowOptions, checkProductId, createProductCapture, DOCUMENT_PATH, FACTS_SCRIPT, frameChange, refusedNote, requestAllowed, TimedOut, withTimeout, type CaptureApps, type CaptureElectron, type CaptureInput, type CaptureSession, type CaptureWindow } from "./capture.js";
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

// extra: what the probe uses (pixels of each frame, the page's answers to the measuring scripts, and the input it got).
function fakeElectron(page: (load: { url: string; fetch: (url: string) => Promise<Response>; request: (url: string) => boolean; log: (message: string, level?: string) => void }) => Promise<void>, extra: { bitmap?: (inputs: number) => Buffer; execute?: (code: string) => unknown; inputs?: CaptureInput[] } = {}) {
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
          capturePage: async () => { const bitmap = extra.bitmap?.(extra.inputs?.length ?? 0); return { isEmpty: () => false, toJPEG: () => JPEG, ...(bitmap ? { toBitmap: () => bitmap } : {}) }; },
          ...(extra.execute ? { executeJavaScript: async (code: string) => extra.execute!(code) } : {}),
          ...(extra.inputs ? { sendInputEvent: (event: CaptureInput) => { extra.inputs!.push(event); } } : {}),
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

// A frame of raw BGRA pixels: one flat colour, or with a block that moves by `shift`.
const W = 64, H = 40;
function bitmap(shift: number | null): Buffer {
  const b = Buffer.alloc(W * H * 4, 255);
  if (shift === null) return b;
  for (let y = 10; y < 30; y++) for (let x = 0; x < 16; x++) { const o = (y * W + ((x + shift) % W)) * 4; b[o] = 0; b[o + 1] = 0; b[o + 2] = 200; }
  return b;
}
const TIMING = { idleMs: 0, afterClickMs: 0, holdMs: 0, fpsMs: 5 };
const answers = (code: string) => (code === FACTS_SCRIPT ? { canvas: true, target: { x: 640, y: 400, what: "button", label: "Start" } } : 60);

describe("the interaction probe", () => {
  it("compares frames and tells a blank page", () => {
    expect(frameChange(bitmap(0), bitmap(0))).toBe(0);
    expect(frameChange(bitmap(0), bitmap(20))!).toBeGreaterThan(0.05);
    expect(frameChange(bitmap(0), null)).toBeNull();
    expect(blankFrame(bitmap(null))).toBe(true);
    expect(blankFrame(bitmap(0))).toBe(false);
  });

  it("presses keys, clicks the main button, keeps the frames and says the page reacted", async () => {
    const inputs: CaptureInput[] = [];
    const { electron } = fakeElectron(async ({ log }) => { setTimeout(() => log("Uncaught TypeError: car is undefined"), 0); }, { bitmap: (n) => bitmap(n > 0 ? n : 0), execute: answers, inputs });
    const result = await createProductCapture(electron, shotsDir, { probe: TIMING })({ workspace, folder: "shop", entry: "shop/index.html", kind: "web", shots, probe: true });
    expect(inputs.some((e) => e.type === "keyDown" && e.keyCode === "Return")).toBe(true);
    expect(inputs.some((e) => e.type === "keyDown" && e.keyCode === "Up")).toBe(true);
    expect(inputs.some((e) => e.type === "keyDown" && e.keyCode === "W")).toBe(true);
    expect(inputs.find((e) => e.type === "mouseDown")).toMatchObject({ x: 640, y: 400 });
    expect(result!.probe).toMatchObject({ blank: false, canvas: true, fps: 60, changedWithoutInput: 0, respondsToInput: true, frames: ["after-click.jpg", "after-keys.jpg"] });
    expect(result!.probe!.actions).toContain('clicked the button "Start"');
    expect(result!.probe!.changedAfterInput!).toBeGreaterThan(0.05);
    expect(result!.shots.map((x) => x.name)).toEqual(["desktop.jpg", "phone.jpg", "desktop-later.jpg", "after-click.jpg", "after-keys.jpg"]);
  });

  it("says a page that ignores input and draws nothing does so", async () => {
    const { electron } = fakeElectron(async () => undefined, { bitmap: () => bitmap(null), execute: answers, inputs: [] });
    const result = await createProductCapture(electron, shotsDir, { probe: TIMING })({ workspace, folder: "shop", entry: "shop/index.html", kind: "web", shots, probe: true });
    expect(result!.probe).toMatchObject({ blank: true, respondsToInput: false });
  });

  it("runs no probe unless asked, and never for a document", async () => {
    const inputs: CaptureInput[] = [];
    const { electron } = fakeElectron(async () => undefined, { bitmap: () => bitmap(0), execute: answers, inputs });
    expect((await createProductCapture(electron, shotsDir, { probe: TIMING })({ workspace, folder: "shop", entry: "shop/index.html", kind: "web", shots }))!.probe).toBeUndefined();
    expect(inputs).toEqual([]);
  });
});

describe("capturing an app in the sandbox", () => {
  let server: http.Server;
  let port = 0;
  beforeEach(async () => {
    server = http.createServer((req, res) => { res.writeHead(200, { "Content-Type": "text/html" }); res.end(`<h1>Racer ${req.method} ${req.url}</h1>`); });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as { port: number }).port;
  });
  afterEach(() => new Promise<void>((r) => server.close(() => r())));

  const fakeSandbox = (answer: Partial<Awaited<ReturnType<CaptureApps["start"]>>> = {}, docker: { state: string; message: string | null } = { state: "ready", message: null }) => {
    const calls: string[] = [];
    const apps: CaptureApps = {
      dockerState: async () => docker,
      start: async (projectId, product, ws, scripts) => { calls.push(`start ${projectId} ${product.id} ${product.folder} ${ws === workspace} ${scripts?.join(",")}`); return { state: "running", message: null, port, log: [], ...answer }; },
      stop: async (projectId, productId) => { calls.push(`stop ${projectId} ${productId}`); },
    };
    return { apps, calls };
  };

  it("starts it by its script in its own sandbox entry, shows it through the proxy, and stops it", async () => {
    const { apps, calls } = fakeSandbox();
    const bodies: string[] = [];
    const { electron } = fakeElectron(async ({ url, fetch }) => { bodies.push(await (await fetch(url)).text()); });
    const result = await createProductCapture(electron, shotsDir, { apps })({ workspace, folder: "shop", entry: "shop/package.json", kind: "app", shots, projectId: "p1", productId: "racer", script: "start" });
    expect(bodies[0]).toContain("<h1>Racer GET /</h1>");
    expect(result!.shots).toHaveLength(3);
    expect(calls).toEqual([`start p1 ${checkProductId("racer")} shop true start`, `stop p1 ${checkProductId("racer")}`]);
    expect(checkProductId("racer")).toBe("racer-visual-check");
  });

  it("says plainly when there is no sandbox or Docker is not running, without starting anything", async () => {
    const { electron, state } = fakeElectron(async () => undefined);
    const none = await createProductCapture(electron, shotsDir, { apps: null })({ workspace, folder: "shop", entry: "shop/package.json", kind: "app", shots, script: "start" });
    expect(none).toMatchObject({ shots: [], unavailable: expect.stringContaining("no sandbox") });
    const { apps, calls } = fakeSandbox({}, { state: "not_running", message: "Docker is installed but not running. Start Docker Desktop and try again." });
    const off = await createProductCapture(electron, shotsDir, { apps })({ workspace, folder: "shop", entry: "shop/package.json", kind: "app", shots, script: "start" });
    expect(off!.unavailable).toContain("Docker is installed but not running");
    expect(calls).toEqual([]);
    expect(state.windows).toHaveLength(0);
  });

  it("gives back why an app did not start, with the end of its log", async () => {
    const { apps, calls } = fakeSandbox({ state: "failed", port: null, message: "Installing the packages failed. The log below says why.", log: ["npm ERR! 404 Not Found - three@99"] });
    const { electron, state } = fakeElectron(async () => undefined);
    const result = await createProductCapture(electron, shotsDir, { apps })({ workspace, folder: "shop", entry: "shop/package.json", kind: "app", shots, script: "start", productId: "racer" });
    expect(result!.startFailure).toContain("Installing the packages failed");
    expect(result!.startFailure).toContain("three@99");
    expect(calls.at(-1)).toBe(`stop visual-check ${checkProductId("racer")}`);
    expect(state.windows).toHaveLength(0);
  });
});
