import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo, type Socket } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// The preview's web server. Each preview has an origin of its own, http://<label>.localhost:<port>: a page sees
// plain http, and the label can be guessed by nobody, so it is also the key to the content. The server listens
// on this computer's loopback addresses only, and answers only a request whose Host is exactly one of the
// authorities it was told about. Other programs can see the port; without the label they get nothing.

export interface PreviewRoutes {
  knows(authority: string): boolean;
  respond(request: Request): Response | Promise<Response>;
  // The port of the running app behind an authority, for its WebSockets; null for anything else.
  appPort(authority: string): number | null;
}

export interface PreviewServer {
  port: number;
  // Ends the sockets of one authority (its app stopped).
  drop(authority: string): void;
  close(): void;
}

export interface OriginKey { secret: string; port: number }

// Kept in the app's data, so a preview keeps its origin (and what its page saved) from one run to the next.
export function readOriginKey(file: string): OriginKey {
  try {
    const { secret, port } = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<OriginKey>;
    if (typeof secret === "string" && /^[0-9a-f]{64}$/.test(secret)) return { secret, port: Number.isInteger(port) && port! > 1023 && port! < 65536 ? port! : 0 };
  } catch {
    // None yet, or unreadable: a new one.
  }
  return { secret: crypto.randomBytes(32).toString("hex"), port: 0 };
}

export function writeOriginKey(file: string, key: OriginKey): void {
  fs.writeFileSync(file, JSON.stringify(key), { mode: 0o600 });
}

export function previewAuthority(secret: string, id: string, port: number): string {
  return `${id.slice(0, 1)}${crypto.createHmac("sha256", secret).update(id).digest("hex").slice(0, 32)}.localhost:${port}`;
}

const MAX_BODY = 25_000_000;
// About one hop of the connection, or something fetch sets itself (accept-encoding: it must be able to unpack the answer).
const NOT_FORWARDED = new Set(["connection", "keep-alive", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "expect", "content-length", "accept-encoding"]);
const PLAIN = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" };

const refuse = (res: http.ServerResponse, status: number, text: string) => {
  if (res.headersSent || res.destroyed) return void res.destroy();
  res.writeHead(status, PLAIN);
  res.end(text);
};

async function answer(routes: PreviewRoutes, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const authority = req.headers.host ?? "";
  if (!routes.knows(authority) || !req.url?.startsWith("/")) return refuse(res, 403, "Open this preview from Orqestra.");
  // A service worker would outlive the page and answer in the server's place, without the preview's rules.
  if (req.headers["service-worker"] !== undefined || req.headers["sec-fetch-dest"] === "serviceworker") return refuse(res, 403, "Service workers do not run in the preview.");
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (value !== undefined && !NOT_FORWARDED.has(name)) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return refuse(res, 413, "Too large for the preview.");
    chunks.push(chunk);
  }
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  const method = req.method ?? "GET";
  let request: Request;
  try {
    request = new Request(`http://${authority}${req.url}`, { method, headers, signal: gone.signal, ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }) });
  } catch {
    return refuse(res, 405, "Not allowed");
  }
  const response = await routes.respond(request);
  const out: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => { out[name] = value; });
  // A cookie stays with the preview that set it.
  const cookies = response.headers.getSetCookie().map((c) => c.replace(/;\s*domain=[^;]*/gi, ""));
  if (cookies.length) out["set-cookie"] = cookies;
  res.writeHead(response.status, out);
  if (!response.body) return void res.end();
  // Events (server-sent) arrive as they are written.
  res.flushHeaders();
  await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), res);
}

// A WebSocket to the running app, passed on byte for byte. Only the preview's own page may open one.
function upgrade(routes: PreviewRoutes, req: http.IncomingMessage, socket: Socket, head: Buffer, open: Map<string, Set<Socket>>): void {
  socket.on("error", () => undefined);
  const authority = req.headers.host ?? "";
  const port = routes.knows(authority) && req.headers.origin === `http://${authority}` && req.url?.startsWith("/") ? routes.appPort(authority) : null;
  if (!port || req.headers.upgrade?.toLowerCase() !== "websocket") return void socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
  const up = net.connect(port, "127.0.0.1");
  const held = open.get(authority) ?? new Set<Socket>();
  open.set(authority, held.add(socket).add(up));
  const end = () => { held.delete(socket); held.delete(up); socket.destroy(); up.destroy(); };
  up.on("error", end).on("close", end);
  socket.on("close", end);
  up.once("connect", () => {
    // The app sees itself as the page's own host, so its same-origin checks pass.
    const local: Record<string, string> = { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` };
    let lines = `GET ${req.url} HTTP/1.1\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines += `${req.rawHeaders[i]}: ${local[req.rawHeaders[i]!.toLowerCase()] ?? req.rawHeaders[i + 1]}\r\n`;
    up.write(`${lines}\r\n`, "latin1");
    up.write(head);
    socket.setNoDelay(true).pipe(up).pipe(socket);
  });
}

async function listen(server: http.Server, port: number, host: string): Promise<NodeJS.ErrnoException | null> {
  return new Promise((resolve) => {
    const failed = (error: NodeJS.ErrnoException) => resolve(error);
    server.once("error", failed);
    server.listen(port, host, () => { server.off("error", failed); resolve(null); });
  });
}

// `preferred` keeps the origin from last time; another port is taken if that one is busy. A browser resolves
// *.localhost to ::1 as well as 127.0.0.1, so both are held, or neither: no other program may answer on one.
export async function openPreviewServer(routes: PreviewRoutes, preferred = 0): Promise<PreviewServer> {
  const open = new Map<string, Set<Socket>>();
  const make = () => {
    const server = http.createServer((req, res) => { answer(routes, req, res).catch(() => refuse(res, 502, "The preview could not answer.")); });
    server.on("upgrade", (req, socket, head) => upgrade(routes, req, socket as Socket, head, open));
    return server;
  };
  for (const wanted of [...(preferred ? [preferred] : []), 0, 0, 0, 0, 0]) {
    const four = make();
    if (await listen(four, wanted, "127.0.0.1")) continue;
    const port = (four.address() as AddressInfo).port;
    const six = make();
    const failed = await listen(six, port, "::1");
    if (failed?.code === "EADDRINUSE") { four.close(); continue; }
    const drop = (authority: string) => { for (const socket of open.get(authority) ?? []) socket.destroy(); open.delete(authority); };
    return {
      port,
      drop,
      close() {
        for (const authority of [...open.keys()]) drop(authority);
        for (const server of [four, six]) { server.close(); server.closeAllConnections(); }
      },
    };
  }
  throw new Error("No address is free on this computer for the preview.");
}
