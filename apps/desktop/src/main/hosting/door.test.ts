import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDoor, type Door } from "./door";

// The door against real sockets: a real HTTP server plays the hosted project, and `connect` goes straight to it (the relay and the worker have
// tests of their own, and the whole way is in apps/live-server/src/hosting.e2e.test.mjs).
describe("the door to a hosted project", () => {
  let project: http.Server;
  let door: Door;
  let seen: http.IncomingMessage[];
  let answer: http.RequestListener;
  let offline: string | null;
  let streams: Duplex[];

  const connect = async (): Promise<Duplex> => {
    if (offline) throw new Error(offline);
    const s = net.connect((project.address() as net.AddressInfo).port, "127.0.0.1");
    streams.push(s);
    return s;
  };
  // As the window asks: with the door's cookie, which the window's session holds.
  const ask = (path: string, headers: Record<string, string> = {}, body?: string, key = `${door.key.name}=${door.key.value}`) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const cookie = [headers.cookie, key].filter(Boolean).join("; ");
      // A connection of its own each time: every test opens the door at the same address, and a kept one would belong to the door before.
      const r = http.request(`${door.origin}${path}`, { agent: false, method: body === undefined ? "GET" : "POST", headers: { ...headers, ...(cookie ? { cookie } : {}) } }, (res) => {
        let text = "";
        res.on("data", (d: Buffer) => (text += d.toString())).on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text })).on("error", reject);
      });
      r.on("error", reject);
      r.end(body);
    });

  beforeEach(async () => {
    seen = [];
    streams = [];
    offline = null;
    answer = (_req, res) => res.end("hello");
    project = http.createServer((req, res) => (seen.push(req), answer(req, res)));
    await new Promise<void>((r) => project.listen(0, "127.0.0.1", r));
    door = await openDoor("me/owner/game", connect);
  });
  afterEach(() => {
    door.close();
    project.closeAllConnections();
    project.close();
  });

  it("opens only for its own window: not for another program, a web page or another name for this computer", async () => {
    expect((await ask("/")).body).toBe("hello");
    expect(await ask("/", {}, undefined, "")).toMatchObject({ status: 403 });
    expect(await ask("/", {}, undefined, `${door.key.name}=${"x".repeat(door.key.value.length)}`)).toMatchObject({ status: 403 });
    expect(await ask("/", { host: `localhost:${new URL(door.origin).port}` })).toMatchObject({ status: 403 });
    expect(await ask("/", { host: "evil.example" })).toMatchObject({ status: 403 });
    const refused = await new Promise<number>((r) => http.get(`${door.origin}/live`, { agent: false, headers: { connection: "Upgrade", upgrade: "websocket" } }, (res) => r(res.statusCode ?? 0)));
    expect(refused).toBe(403);
    expect(seen).toHaveLength(1);
    // Only on this computer, and with a key of its own each time.
    expect(door.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const other = await openDoor("me/owner/other", connect);
    expect(other.key.value).not.toBe(door.key.value);
    other.close();
  });

  it("is https for the project and the window's own address for the window, and keeps its key to itself", async () => {
    const own = door.origin.replace("http:", "https:");
    answer = (req, res) => {
      let body = "";
      req.on("data", (d: Buffer) => (body += d.toString())).on("end", () => {
        res.writeHead(302, { location: `${own}/lobby?x=1`, "access-control-allow-origin": own, "set-cookie": ["sid=1; Path=/; Secure; HttpOnly", `${door.key.name}=stolen; Path=/`], "x-body": body });
        res.end();
      });
    };
    const r = await ask("/join", { origin: door.origin, referer: `${door.origin}/start`, cookie: "sid=0", "x-game": "1" }, "a=1");
    expect(seen[0]!.headers).toMatchObject({ host: new URL(door.origin).host, origin: own, referer: `${own}/start`, cookie: "sid=0", "x-game": "1" });
    expect(r).toMatchObject({ status: 302, headers: { location: `${door.origin}/lobby?x=1`, "access-control-allow-origin": door.origin, "set-cookie": ["sid=1; Path=/; Secure; HttpOnly"], "x-body": "a=1" } });
    // Someone else's address is left as it is, also one that begins the same.
    answer = (_req, res) => res.writeHead(302, { location: `${own}9/` }).end();
    const s = await ask("/", { origin: "https://elsewhere.example", referer: `${door.origin}9/` });
    expect(seen[1]!.headers).toMatchObject({ origin: "https://elsewhere.example", referer: `${door.origin}9/` });
    expect(s.headers.location).toBe(`${own}9/`);
    // With only the door's cookie there is none for the project.
    expect(seen[1]!.headers.cookie).toBeUndefined();
  });

  it("passes on what the project says while it says it, and lets go when the window does", async () => {
    let closed = false;
    answer = (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: one\n\n");
      res.on("close", () => (closed = true));
    };
    const got = await new Promise<string>((resolve, reject) => {
      const r = http.get(`${door.origin}/events`, { agent: false, headers: { cookie: `${door.key.name}=${door.key.value}` } }, (res) => res.once("data", (d: Buffer) => (resolve(d.toString()), r.destroy())));
      r.on("error", reject);
    });
    expect(got).toBe("data: one\n\n");
    await expect.poll(() => closed).toBe(true);
  });

  it("carries a live connection both ways, to its last word", async () => {
    let head = "";
    let there: Duplex | null = null;
    project.on("upgrade", (req, socket) => {
      there = socket;
      head = JSON.stringify({ url: req.url, cookie: req.headers.cookie ?? null, origin: req.headers.origin, upgrade: req.headers.upgrade });
      socket.write("HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n");
      socket.on("data", (d: Buffer) => (d.toString() === "bye" ? socket.end("last word") : socket.write(d.toString().toUpperCase())));
    });
    const socket = await new Promise<Duplex>((resolve, reject) => {
      const r = http.get(`${door.origin}/live?room=1`, { headers: { connection: "Upgrade", upgrade: "websocket", origin: door.origin, cookie: `${door.key.name}=${door.key.value}` } });
      r.on("upgrade", (_res, s) => resolve(s)).on("error", reject);
    });
    let got = "";
    let ended = false;
    socket.on("data", (d: Buffer) => (got += d.toString())).on("end", () => (ended = true));
    socket.write("hi");
    await expect.poll(() => got).toBe("HI");
    expect(JSON.parse(head)).toEqual({ url: "/live?room=1", cookie: null, origin: door.origin.replace("http:", "https:"), upgrade: "websocket" });
    socket.write("bye");
    await expect.poll(() => [got, ended]).toEqual(["HIlast word", true]);
    await expect.poll(() => there!.destroyed && streams.every((s) => s.destroyed)).toBe(true);
  });

  it("says in plain words why the project cannot be seen, and tries again by itself", async () => {
    offline = "worker_offline";
    const page = await ask("/play", { "sec-fetch-dest": "document" });
    expect(page).toMatchObject({ status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    expect(page.body).toContain("hosting server is not connected");
    expect(page.body).toMatch(/http-equiv="refresh" content="\d"/);
    // A script or a picture gets a short line, not a page.
    expect(await ask("/a.js")).toMatchObject({ status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    for (const [why, says] of [["not_signed_in", "Sign in"], ["too_many", "too many"], ["daily_limit", "traffic"], ["lost", "cannot be reached"], ["<script>", "cannot be reached"]] as const) {
      offline = why;
      const p = await ask("/", { "sec-fetch-dest": "document" });
      expect(p.body, why).toContain(says);
      expect(p.body, why).not.toContain("<script>");
    }
    offline = null;
    expect((await ask("/play")).body).toBe("hello");
    // The connection broke in the middle of an answer that had not begun.
    answer = (req) => req.socket.destroy();
    expect((await ask("/", { "sec-fetch-dest": "document" })).status).toBe(502);
  });

  it("is at the same address every time, so what the project saved in the window is still there", async () => {
    const { origin } = door;
    door.close();
    door = await openDoor("me/owner/game", connect);
    expect(door.origin).toBe(origin);
    const another = await openDoor("me/owner/another", connect);
    expect(another.origin).not.toBe(origin);
    another.close();
    // Taken: the project opens all the same.
    const second = await openDoor("me/owner/game", connect);
    expect(second.origin).not.toBe(origin);
    second.close();
  });

  it("ends what is open when it is closed", async () => {
    answer = () => undefined;
    const waiting = ask("/slow").catch((e: Error) => e.message);
    await expect.poll(() => seen.length).toBe(1);
    door.close();
    expect(await waiting).toMatch(/hang up|ECONNRESET/);
    await expect.poll(() => streams.every((s) => s.destroyed)).toBe(true);
    await expect(ask("/")).rejects.toThrow();
  });
});
