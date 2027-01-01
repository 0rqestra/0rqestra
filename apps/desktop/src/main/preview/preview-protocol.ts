import fs from "node:fs";
import path from "node:path";
import { session, type BrowserWindow } from "electron";
import { PREVIEW_HEADERS, previewHost, resolvePreview, withoutWebRtc } from "./products";
import { problemFromConsole, ProblemThrottle } from "./problems";
import { PICKER_PATH, PICKER_SCRIPT, withPicker } from "./picker";
import { appHost, proxyToApp } from "./app-proxy";
import { openPreviewServer, previewAuthority, readOriginKey, writeOriginKey, type PreviewServer } from "./preview-server";

// The preview's server (preview-server.ts) serves a project's own files to the preview frame, and nothing else.
// A host is known only after the window asked for that project's products. Here a "host" is an authority:
// <unguessable label>.localhost:<port>.

const hosts = new Map<string, string>();
const projects = new Map<string, string>();
let server: PreviewServer | null = null;
let secret = "";

// Empty when no server runs (the web version): then there is nothing to show.
const authority = (id: string) => (server ? previewAuthority(secret, id, server.port) : "");

export function rememberPreviewHost(projectId: string, workspace: string): string {
  const host = authority(previewHost(projectId));
  if (!host) return host;
  hosts.set(host, workspace);
  projects.set(host, projectId);
  return host;
}

// Running apps (main/sandbox): their own host, and the port they answer on while they run.
const apps = new Map<string, number | null>();

export function rememberAppHost(projectId: string, productId: string, port: number | null): string {
  const host = authority(appHost(projectId, productId));
  if (!host) return host;
  if (apps.get(host) && apps.get(host) !== port) server?.drop(host);
  apps.set(host, port);
  return host;
}

const picker = (request: Request) => new Response(request.method === "HEAD" ? null : PICKER_SCRIPT, { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/javascript; charset=utf-8" } });
const text = (status: number, body: string) => new Response(body, { status, headers: { ...PREVIEW_HEADERS, "Content-Type": "text/plain; charset=utf-8" } });

function respond(request: Request): Response | Promise<Response> {
  const url = new URL(request.url);
  // A running app gets its own requests (any method: it may have forms and an API), passed to its port.
  if (apps.has(url.host)) {
    if (url.pathname === `/${PICKER_PATH}`) return picker(request);
    const port = apps.get(url.host);
    if (!port) return text(503, "The app is not running. Start it from the preview.");
    return proxyToApp(request, port);
  }
  if (request.method !== "GET" && request.method !== "HEAD") return text(405, "Not allowed");
  // The Select script (picker.ts) is served at a reserved path of every known project.
  if (url.pathname === `/${PICKER_PATH}`) return picker(request);
  const answer = resolvePreview(request.url, (host) => hosts.get(host) ?? null);
  if (answer.status !== 200) return text(answer.status, answer.reason);
  const body = answer.type.startsWith("text/html") ? withoutWebRtc(withPicker(fs.readFileSync(answer.file, "utf8"))) : fs.readFileSync(answer.file);
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers: { ...PREVIEW_HEADERS, "Content-Type": answer.type } });
}

// Errors from a previewed page reach the window as "team:preview-problem", with the project they belong to.
export function watchPreviewProblems(window: BrowserWindow): void {
  // The preview's Connection-Allowlist stops WebRTC altogether (products.ts). This also stops its UDP for the whole
  // window, whose own pages use no WebRTC, should a Chromium without that header ever run it.
  window.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  const throttle = new ProblemThrottle();
  window.webContents.on("console-message", (event) => {
    let frameUrl: string | null;
    try {
      frameUrl = event.frame?.url ?? null;
    } catch {
      frameUrl = null;
    }
    const problem = problemFromConsole({ level: event.level, message: event.message, lineNumber: event.lineNumber, sourceId: event.sourceId, frameUrl }, (host) => hosts.has(host));
    if (!problem || !throttle.allow(problem) || window.isDestroyed()) return;
    const projectId = projects.get(problem.host);
    if (!projectId) return;
    window.webContents.send("team:preview-problem", { projectId, kind: problem.kind, message: problem.message, page: problem.page, source: problem.source, line: problem.line });
  });
}

// Starts the server. `dataDir` keeps the key to the origins, so they stay the same from one run to the next.
export async function startPreview(dataDir: string): Promise<void> {
  // A page in the preview never downloads anything to the user's computer.
  session.defaultSession.on("will-download", (event) => event.preventDefault());
  const file = path.join(dataDir, "preview-origin.json");
  const key = readOriginKey(file);
  const opened = await openPreviewServer({ knows: (host) => hosts.has(host) || apps.has(host), respond, appPort: (host) => apps.get(host) ?? null }, key.port);
  secret = key.secret;
  server = opened;
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    writeOriginKey(file, { secret: key.secret, port: opened.port });
  } catch {
    // The origins are then new next time; the preview works all the same.
  }
}

export function isPreviewUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.protocol === "http:" && !parsed.username && !parsed.password && (hosts.has(parsed.host) || apps.has(parsed.host));
}
