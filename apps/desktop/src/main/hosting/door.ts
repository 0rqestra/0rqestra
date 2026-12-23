// The way from a hosted project's window to the project. The project has no address on the internet, so the window opens one on this computer
// (127.0.0.1) that only that window can use, and what it asks goes through the relay to the hosting worker (hosted-connection.ts).
//
// The project is told that it is on https, as it would be anywhere else: sign-ins and redirects are written for that. The browser treats
// 127.0.0.1 as just as safe, so only the addresses in a few headers are turned around on the way.

import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";

export interface Door {
  origin: string;
  // The cookie that lets a window in. It is set in the window's own session, where neither the page nor another program can read it.
  key: { name: string; value: string };
  close(): void;
}

const KEY = "orq_door";
// About one hop of the connection, not for the next.
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);

// Why there is no connection (the relay's word for it, relay-link.ts), for the person who waits.
const SIGN_IN = "Sign in to Orqestra to see this project.";
const WHY: Record<string, string> = {
  worker_offline: "Orqestra's hosting server is not connected right now.",
  too_many: "You have too many hosted projects open. Close one of them.",
  daily_limit: "Today's traffic for hosted projects is used up. They open again after midnight (UTC).",
  not_signed_in: SIGN_IN,
  invalid_session: SIGN_IN,
  session_expired: SIGN_IN,
  broken: "The connection to the project was lost.",
};

// Says why instead of showing the project: a page that tries again by itself, or a line for what is no page. Also the gateway's words to a member.
export function refuse(req: http.IncomingMessage, res: http.ServerResponse, status: number, text: string): void {
  if (res.headersSent || res.destroyed) return void res.destroy();
  const page = status !== 403 && req.headers["sec-fetch-dest"] === "document";
  res.writeHead(status, { "content-type": `text/${page ? "html" : "plain"}; charset=utf-8`, "cache-control": "no-store" });
  res.end(page ? `<!doctype html><meta http-equiv="refresh" content="5"><title>Waiting for the project</title><style>:root{color-scheme:light dark}body{font:16px system-ui;display:grid;place-items:center;min-height:90vh;text-align:center}</style><main><h1>${text}</h1><p>Trying again every few seconds…</p></main>` : `${text}\n`);
}

// The same address each time, since that is what the browser keeps a project's saved data by; another one if it is taken.
async function listen(server: http.Server, name: string): Promise<number> {
  const digest = createHash("sha256").update(name).digest();
  for (const port of [...[0, 4, 8, 12, 16].map((at) => 20_000 + (digest.readUInt32BE(at) % 12_000)), 0]) {
    const ok = await new Promise<boolean>((resolve) => {
      const failed = () => resolve(false);
      server.once("error", failed);
      server.listen(port, "127.0.0.1", () => (server.off("error", failed), resolve(true)));
    });
    if (ok) return (server.address() as AddressInfo).port;
  }
  throw new Error("No address is free on this computer.");
}

// `name` says whose window it is and to which project; `connect` gives one connection to the project, or fails with why there is none.
export async function openDoor(name: string, connect: () => Promise<Duplex>): Promise<Door> {
  const secret = randomBytes(32).toString("base64url");
  const sockets = new Set<Duplex>();
  let own = "";

  const cookies = (req: http.IncomingMessage) => (req.headers.cookie ?? "").split(/;\s*/).filter(Boolean);
  const mine = (req: http.IncomingMessage) => req.headers.host === own && cookies(req).includes(`${KEY}=${secret}`);
  const turn = (value: string, from: string, to: string) => (value === `${from}://${own}` || value.startsWith(`${from}://${own}/`) ? to + value.slice(from.length) : value);

  const toProject = (req: http.IncomingMessage): http.OutgoingHttpHeaders => {
    const out: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) out[k] = k === "origin" || k === "referer" ? turn(String(v), "http", "https") : v;
    const rest = cookies(req).filter((c) => !c.startsWith(`${KEY}=`));
    if (rest.length) out.cookie = rest.join("; ");
    else delete out.cookie;
    return out;
  };
  const toWindow = (headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders => {
    const out: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(headers)) if (!HOP.has(k)) out[k] = k === "location" || k === "access-control-allow-origin" ? turn(String(v), "https", "http") : v;
    if (headers["set-cookie"]) out["set-cookie"] = headers["set-cookie"].filter((c) => !c.trimStart().startsWith(`${KEY}=`));
    return out;
  };
  const why = (error: unknown) => WHY[error instanceof Error ? error.message : ""] ?? "Orqestra cannot be reached right now. Check your internet connection.";

  const server = http.createServer((req, res) => {
    if (!mine(req)) return refuse(req, res, 403, "Open this project from Orqestra.");
    connect().then((stream) => {
      if (res.destroyed) return void stream.destroy();
      const up = http.request({ createConnection: () => stream, method: req.method, path: req.url, headers: toProject(req) }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.statusMessage, toWindow(r.headers));
        res.flushHeaders();
        r.on("error", () => res.destroy());
        r.pipe(res);
      });
      up.on("error", () => refuse(req, res, 502, WHY.broken!));
      res.on("close", () => stream.destroy());
      req.pipe(up);
    }, (error: unknown) => refuse(req, res, 503, why(error)));
  });

  server.on("upgrade", (req, socket: Socket, head) => {
    sockets.add(socket);
    socket.on("error", () => undefined).on("close", () => sockets.delete(socket));
    const no = (status: number) => socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`);
    if (!mine(req)) return void no(403);
    connect().then((stream) => {
      stream.on("error", () => undefined).on("close", () => socket.destroySoon());
      if (socket.destroyed) return void stream.destroy();
      socket.on("close", () => stream.destroy()).setNoDelay(true);
      const headers = Object.entries({ ...toProject(req), connection: "Upgrade", upgrade: req.headers.upgrade });
      stream.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers.map(([k, v]) => `${k}: ${String(v)}\r\n`).join("")}\r\n`, "latin1");
      stream.write(head);
      socket.pipe(stream).pipe(socket);
    }, () => no(503));
  });

  own = `127.0.0.1:${await listen(server, name)}`;
  return {
    origin: `http://${own}`,
    key: { name: KEY, value: secret },
    close() {
      server.close();
      server.closeAllConnections();
      for (const s of sockets) s.destroy();
    },
  };
}
