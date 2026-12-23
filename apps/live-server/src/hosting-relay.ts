import type http from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { silentLogger, type Logger } from "./log.js";
import { CLOSE } from "./protocol.js";
import { AuthError, type Verifier } from "./supabase-auth.js";

// Hosted projects have no public address: they are seen inside the app only, by the project's members. An app and the hosting worker meet
// here. Both connect to this server, so the worker opens no port to the internet. The relay says who is asking (it checked the session with
// Supabase; an app can never name itself) and passes the bytes on unread. Whether that person may open a project is the worker's question to
// the database, for every request (apps/cloud/src/hosting/gateway.ts). The two ends are apps/desktop/src/main/hosting/relay-link.ts.
//
// Text frames are JSON:
//   both, first:      {type:"auth", token, as:"app"|"worker"} -> {type:"ready", expiresAt}. Again with a renewed token, to stay past its end.
//   both:             {type:"ping"} -> {type:"pong"}
//   to the worker:    {type:"open", channel, user} when an app has come, {type:"gone", channel} when it has left
//   from the worker:  {type:"drop", channel} to end one app's connection
// Binary frames are the tunnel's bytes. On the worker's side each begins with the app's channel number (4 bytes).
// A connection that is ended is told why in the close reason (one word, for the app to explain).

export const HOSTING_PATH = "/v1/hosting";
// Every end that is not about the session (those use CLOSE): the reason says which.
const ENDED = 4010;
const MAX_FRAME = 128 * 1024;

export interface HostingRelayOptions {
  authTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  // How often a quiet connection's session, and the worker's registration, are asked about again.
  recheckMs?: number;
  maxApps?: number;
  maxPerUser?: number;
  // What may wait for an app that reads slowly before it is dropped, and for the worker before the apps that send have to wait.
  appBufferBytes?: number;
  workerBufferBytes?: number;
  // All traffic in one day (UTC). The droplets' included traffic is far above this, so hosting can never lead to a bill for it.
  dailyBytes?: number;
  now?: () => number;
}

export interface HostingRelay {
  upgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void;
  // `waiting`: bytes held for the worker right now.
  stats(): { worker: string | null; apps: number; waiting: number; bytesToday: number };
  close(): void;
}

interface Conn {
  ws: WebSocket;
  // Null until it has signed in.
  as: "app" | "worker" | null;
  // The person's id, or the worker's.
  who: string;
  token: string;
  channel: number;
  alive: boolean;
  timer: NodeJS.Timeout | null;
  // Sign-ins are handled one at a time.
  queue: Promise<void>;
}

export function startHostingRelay(verifier: Verifier, o: HostingRelayOptions = {}, log: Logger = silentLogger): HostingRelay {
  const now = o.now ?? Date.now;
  const maxApps = o.maxApps ?? 40;
  const maxPerUser = o.maxPerUser ?? 4;
  const appBuffer = o.appBufferBytes ?? 4 * 1024 * 1024;
  const workerBuffer = o.workerBufferBytes ?? 8 * 1024 * 1024;
  const dailyBytes = o.dailyBytes ?? 5 * 1024 ** 3;
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
  const conns = new Set<Conn>();
  const apps = new Map<number, Conn>();
  const held = new Set<Conn>();
  let worker: Conn | null = null;
  let lastChannel = 0;
  let day = 0;
  let spent = 0;

  const send = (c: Conn | null, frame: Record<string, unknown>): void => {
    if (c?.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(frame));
  };

  const end = (c: Conn, reason: string, code: number = ENDED): void => {
    if (!conns.delete(c)) return;
    if (c.timer) clearTimeout(c.timer);
    held.delete(c);
    log("info", "hosting connection ended", { as: c.as, who: c.who, reason });
    // One that does not read would keep what waits for it until it has read it all.
    if (c.ws.bufferedAmount > MAX_FRAME) c.ws.terminate();
    else c.ws.close(code, reason);
    if (c === worker) {
      worker = null;
      for (const app of [...apps.values()]) end(app, "worker_offline");
    } else if (apps.delete(c.channel)) send(worker, { type: "gone", channel: c.channel });
  };

  // Counts traffic against the day's limit. False when the day is used up.
  const within = (bytes: number): boolean => {
    const today = Math.floor(now() / 86_400_000);
    if (today !== day) [day, spent] = [today, 0];
    spent += bytes;
    return spent <= dailyBytes;
  };

  const ask = async (as: "app" | "worker", token: string): Promise<{ who: string; expiresAt: number }> => {
    if (as === "app") {
      const s = await verifier.verify(token);
      return { who: s.userId, expiresAt: s.expiresAt };
    }
    const w = await verifier.verifyWorker(token);
    return { who: w.workerId, expiresAt: w.expiresAt };
  };
  const refused = (c: Conn, err: unknown): void => {
    const code = err instanceof AuthError ? err.code : "auth_unavailable";
    end(c, code, code === "session_expired" ? CLOSE.sessionExpired : code === "invalid_session" ? CLOSE.invalidSession : CLOSE.authUnavailable);
  };

  const signIn = async (c: Conn, as: "app" | "worker", token: string): Promise<void> => {
    // One that has ended is not asked about, however many sign-ins it had sent.
    if (!conns.has(c)) return;
    let who: string;
    let expiresAt: number;
    try {
      ({ who, expiresAt } = await ask(as, token));
    } catch (err) {
      return refused(c, err);
    }
    if (!conns.has(c)) return;
    const first = c.as === null;
    if (!first && (c.as !== as || c.who !== who)) return end(c, "identity_changed", CLOSE.identityChanged);
    if (first && as === "worker") {
      if (worker && worker.who !== who) return end(c, "another_worker");
      if (worker) end(worker, "replaced");
      worker = c;
    } else if (first) {
      if (!worker) return end(c, "worker_offline");
      if (!within(0)) return end(c, "daily_limit");
      if (apps.size >= maxApps || [...apps.values()].filter((a) => a.who === who).length >= maxPerUser) return end(c, "too_many");
      c.channel = lastChannel = (lastChannel + 1) >>> 0;
      apps.set(c.channel, c);
    }
    Object.assign(c, { as, who, token });
    if (c.timer) clearTimeout(c.timer);
    c.timer = setTimeout(() => end(c, "session_expired", CLOSE.sessionExpired), Math.max(0, expiresAt - now()));
    if (first) log("info", "hosting connection opened", { as, who });
    send(c, { type: "ready", expiresAt });
    if (first && as === "app") send(worker, { type: "open", channel: c.channel, user: who });
  };

  const control = (c: Conn, text: string): void => {
    let f: Record<string, unknown> = {};
    try {
      f = Object(JSON.parse(text)) as Record<string, unknown>;
    } catch {
      /* refused below */
    }
    if (f.type === "ping") return send(c, { type: "pong" });
    if (f.type === "auth" && typeof f.token === "string" && (f.as === "app" || f.as === "worker")) {
      const { as, token } = f;
      c.queue = c.queue.then(() => signIn(c, as, token));
    } else if (f.type === "drop" && c === worker) {
      const app = apps.get(Number(f.channel));
      if (app) end(app, "dropped");
    } else end(c, "bad_message");
  };

  const release = (): void => {
    if (worker && worker.ws.bufferedAmount > workerBuffer / 2) return;
    for (const c of held) c.ws.resume();
    held.clear();
  };

  const pass = (c: Conn, data: Buffer): void => {
    if (c.as === null) return end(c, "not_authenticated");
    const app = c === worker && data.length >= 4 ? apps.get(data.readUInt32BE(0)) : c;
    // Bytes for an app that has just left.
    if (!app || app === worker || !worker) return;
    if (!within(data.length)) return end(app, "daily_limit");
    if (c === worker) {
      app.ws.send(data.subarray(4));
      if (app.ws.bufferedAmount > appBuffer) end(app, "too_slow");
      return;
    }
    const out = Buffer.allocUnsafe(data.length + 4);
    out.writeUInt32BE(c.channel, 0);
    data.copy(out, 4);
    worker.ws.send(out, release);
    if (worker.ws.bufferedAmount <= workerBuffer) return;
    c.ws.pause();
    held.add(c);
  };

  wss.on("connection", (ws: WebSocket) => {
    const c: Conn = { ws, as: null, who: "", token: "", channel: 0, alive: true, timer: null, queue: Promise.resolve() };
    conns.add(c);
    c.timer = setTimeout(() => end(c, "auth_timeout", CLOSE.authTimeout), o.authTimeoutMs ?? 10_000);
    ws.on("pong", () => (c.alive = true));
    ws.on("message", (data: Buffer, binary: boolean) => {
      c.alive = true;
      if (!conns.has(c)) return;
      if (binary) pass(c, data);
      else control(c, data.toString());
    });
    ws.on("close", () => end(c, "left"));
    ws.on("error", () => undefined);
  });

  const heartbeat = setInterval(() => {
    for (const c of [...conns]) {
      // One that is held back is not read, so its answer cannot be seen.
      if (!c.alive && !held.has(c)) {
        c.ws.terminate();
        end(c, "no_answer");
        continue;
      }
      c.alive = false;
      c.ws.ping();
    }
  }, o.heartbeatIntervalMs ?? 15_000);

  // A sign-out or a revoked worker also ends a connection that is only listening. When Supabase cannot be asked, the next round asks again:
  // the token's own end still holds, and the worker asks the database about every request.
  const recheck = setInterval(() => {
    for (const c of conns) {
      const { as, token } = c;
      if (as) ask(as, token).catch((err: unknown) => (err instanceof AuthError && err.code !== "auth_unavailable" && c.token === token ? refused(c, err) : undefined));
    }
  }, o.recheckMs ?? 60_000);

  return {
    upgrade(req, socket, head) {
      // Room for the ones that have not signed in yet (they have ten seconds).
      if (conns.size >= maxApps + 200) return void socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
    },
    stats: () => ({ worker: worker?.who ?? null, apps: apps.size, waiting: worker?.ws.bufferedAmount ?? 0, bytesToday: spent }),
    close() {
      clearInterval(heartbeat);
      clearInterval(recheck);
      for (const c of [...conns]) end(c, "server_shutdown", 1001);
      wss.close();
    },
  };
}
