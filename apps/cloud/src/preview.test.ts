import { createHmac } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_LIVE_CONNECTIONS, PreviewServer, previewGrant } from "./preview";

// Previews on their own origins (<token>.<domain>), entered only with the owner's grant.

const SECRET = "s".repeat(40);
const DOMAIN = "preview.orqestra.test";
const OWNER = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";

describe("previews on their own origins", () => {
  let now = 1_000_000;
  const server = new PreviewServer(() => now, { domain: DOMAIN, secret: SECRET });
  let port = 0;
  let root = "";
  const get = (host: string, p: string, cookie?: string) =>
    new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: p, headers: { host, ...(cookie ? { cookie } : {}) } }, (res) => {
        let b = "";
        res.on("data", (c: Buffer) => { b += c.toString(); });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: b, headers: res.headers }));
      });
      req.on("error", reject);
      req.end();
    });

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-preview-"));
    fs.writeFileSync(path.join(root, "index.html"), "<h1>Padel</h1>");
    port = await server.listen();
  });
  afterAll(async () => {
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("needs the owner for every link, and gives each link its own origin", () => {
    expect(() => server.link({ kind: "files", root })).toThrow(/owner/);
    const t = server.link({ kind: "files", root }, 60_000, OWNER);
    expect(server.url(t, "index.html")).toBe(`https://${t}.${DOMAIN}/index.html`);
    expect(() => new PreviewServer(Date.now, { domain: "x", secret: "short" })).toThrow();
  });

  it("opens only with the owner's grant, which becomes a cookie for that origin alone", async () => {
    const t = server.link({ kind: "files", root }, 60 * 60_000, OWNER);
    const host = `${t}.${DOMAIN}`;
    // The link alone: nothing.
    expect((await get(host, "/index.html")).status).toBe(403);
    // A made-up grant, one with another person's name put on it, one that ran out, or one from another key: nothing.
    expect((await get(host, `/__orq/enter?g=${now + 60_000}.${OWNER}.${"0".repeat(64)}`)).status).toBe(403);
    expect((await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OWNER, now + 60_000).replace(OWNER, OTHER)}`)).status).toBe(403);
    expect((await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OWNER, now - 1)}`)).status).toBe(403);
    expect((await get(host, `/__orq/enter?g=${previewGrant("x".repeat(40), t, OWNER, now + 60_000)}`)).status).toBe(403);
    // The owner's grant.
    const enter = await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OWNER, now + 60_000)}&next=/index.html`);
    expect(enter.status).toBe(303);
    expect(enter.headers.location).toBe("/index.html");
    const set = String(enter.headers["set-cookie"]);
    expect(set).toMatch(/HttpOnly; Secure; SameSite=None/);
    expect(set).not.toMatch(/Domain=/i);
    const cookie = set.split(";")[0]!;
    const page = await get(host, "/index.html", cookie);
    expect(page.status).toBe(200);
    expect(page.body).toContain("Padel");
    // The cookie does not open another preview, even the same person's.
    const t2 = server.link({ kind: "files", root }, 60 * 60_000, OWNER);
    expect((await get(`${t2}.${DOMAIN}`, "/index.html", cookie)).status).toBe(403);
    // A next= elsewhere is not followed.
    const away = await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OWNER, now + 60_000)}&next=//evil.example/`);
    expect(away.headers.location).toBe("/");
    // Other hosts, and the old path form, are not previews.
    expect((await get(`${t}.evil.example`, "/index.html", cookie)).status).toBe(404);
    expect((await get(DOMAIN, `/p/${t}/index.html`, cookie)).status).toBe(404);
    // When the link ends, so does the cookie's use.
    server.revoke(t);
    expect((await get(host, "/index.html", cookie)).status).toBe(404);
  });

  it("lets in a person the backend vouched for, on a cookie that is theirs alone", async () => {
    const t = server.link({ kind: "files", root }, 60 * 60_000, OWNER);
    const host = `${t}.${DOMAIN}`;
    const enter = await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OTHER, now + 60_000)}`);
    expect(enter.status).toBe(303);
    const cookie = String(enter.headers["set-cookie"]).split(";")[0]!;
    expect((await get(host, "/index.html", cookie)).status).toBe(200);
    // Their cookie with someone else's name on it is nothing.
    expect((await get(host, "/index.html", cookie.replace(OTHER, OWNER))).status).toBe(403);
  });

  it("still takes the older grant (expires.mac), as the owner's only, so the worker can be deployed before the function that signs the new one", async () => {
    const t = server.link({ kind: "files", root }, 60 * 60_000, OWNER);
    const host = `${t}.${DOMAIN}`;
    const legacy = (user: string, expires: number) => `${expires}.${createHmac("sha256", SECRET).update(`grant|${t}|${user}|${expires}`).digest("hex")}`;
    const enter = await get(host, `/__orq/enter?g=${legacy(OWNER, now + 60_000)}`);
    expect(enter.status).toBe(303);
    expect((await get(host, "/index.html", String(enter.headers["set-cookie"]).split(";")[0])).status).toBe(200);
    // An older grant made for someone else, a changed one, one that ran out or one from another key is nothing.
    expect((await get(host, `/__orq/enter?g=${legacy(OTHER, now + 60_000)}`)).status).toBe(403);
    expect((await get(host, `/__orq/enter?g=${now + 60_000}.${"0".repeat(64)}`)).status).toBe(403);
    expect((await get(host, `/__orq/enter?g=${legacy(OWNER, now - 1)}`)).status).toBe(403);
    expect((await get(host, `/__orq/enter?g=${legacy(OWNER, now + 3_600_000)}`)).status).toBe(403);
  });

  it("stops letting a cookie in when it runs out", async () => {
    const t = server.link({ kind: "files", root }, 60 * 60_000, OWNER);
    const host = `${t}.${DOMAIN}`;
    const enter = await get(host, `/__orq/enter?g=${previewGrant(SECRET, t, OWNER, now + 60_000)}`);
    const cookie = String(enter.headers["set-cookie"]).split(";")[0]!;
    expect((await get(host, "/", cookie)).status).toBe(200);
    now += 61 * 60_000;
    expect((await get(host, "/", cookie)).status).toBe(404);
  });
});

// A live connection (WebSocket) to the app a run started, through the same door as a page.
describe("live connections to a run's app", () => {
  const now = 1_000_000;
  const server = new PreviewServer(() => now, { domain: DOMAIN, secret: SECRET });
  let port = 0;
  let root = "";
  let appPort = 0;
  let seen = "";
  // A small app: answers an upgrade request with 101, then sends back whatever it receives, upper-cased.
  const app = net.createServer((s) => {
    let head = "";
    s.on("data", (d: Buffer) => {
      if (!head.includes("\r\n\r\n")) {
        head += d.toString();
        if (head.includes("\r\n\r\n")) {
          seen = head;
          s.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n");
        }
        return;
      }
      s.write(d.toString().toUpperCase());
    });
    s.on("error", () => {});
  });
  const enterCookie = async (token: string, who = OWNER): Promise<string> =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: `/__orq/enter?g=${previewGrant(SECRET, token, who, now + 60_000)}`, headers: { host: `${token}.${DOMAIN}` } }, (res) => {
        res.resume();
        resolve(String(res.headers["set-cookie"]).split(";")[0]!);
      });
      req.on("error", reject);
      req.end();
    });
  // Asks for a live connection; resolves with the open socket, or with the status it was refused with.
  const connect = (token: string, cookie?: string) =>
    new Promise<{ socket?: net.Socket; status?: number }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/chat?room=1", headers: { host: `${token}.${DOMAIN}`, connection: "Upgrade", upgrade: "websocket", authorization: "secret", ...(cookie ? { cookie } : {}) } });
      req.on("upgrade", (_res, socket) => resolve({ socket }));
      req.on("response", (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0 });
      });
      req.on("error", reject);
      req.end();
    });
  const next = (socket: net.Socket) => new Promise<string>((resolve) => socket.once("data", (d: Buffer) => resolve(d.toString())));

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-preview-ws-"));
    port = await server.listen();
    await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
    appPort = (app.address() as net.AddressInfo).port;
  });
  afterAll(async () => {
    app.close();
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("passes a live connection through for someone who is let in, and keeps their cookie and sign-in out of the app", async () => {
    const t = server.link({ kind: "app", host: "127.0.0.1", port: appPort }, 60 * 60_000, OWNER);
    const { socket } = await connect(t, await enterCookie(t));
    expect(socket).toBeDefined();
    socket!.write("hello");
    expect(await next(socket!)).toBe("HELLO");
    expect(seen).toContain("GET /chat?room=1 HTTP/1.1");
    expect(seen).toContain(`host: 127.0.0.1:${appPort}`);
    expect(seen.toLowerCase()).toContain("upgrade: websocket");
    expect(seen.toLowerCase()).not.toContain("cookie");
    expect(seen.toLowerCase()).not.toContain("authorization");
    // A person the backend vouched for gets the same.
    const other = await connect(t, await enterCookie(t, OTHER));
    expect(other.socket).toBeDefined();
    other.socket!.destroy();
    socket!.destroy();
  });

  it("refuses without the cookie, for a page of files, for an unknown link and over the limit", async () => {
    const t = server.link({ kind: "app", host: "127.0.0.1", port: appPort }, 60 * 60_000, OWNER);
    expect((await connect(t)).status).toBe(403);
    expect((await connect(t, "orq_preview=1.x")).status).toBe(403);
    const files = server.link({ kind: "files", root }, 60 * 60_000, OWNER);
    expect((await connect(files, await enterCookie(files))).status).toBe(400);
    expect((await connect("f".repeat(32))).status).toBe(404);
    const cookie = await enterCookie(t);
    const open: net.Socket[] = [];
    for (let i = 0; i < MAX_LIVE_CONNECTIONS; i++) open.push((await connect(t, cookie)).socket!);
    expect((await connect(t, cookie)).status).toBe(503);
    for (const s of open) s.destroy();
  });

  it("ends the live connections when the link ends", async () => {
    const t = server.link({ kind: "app", host: "127.0.0.1", port: appPort }, 60 * 60_000, OWNER);
    const { socket } = await connect(t, await enterCookie(t));
    const closed = new Promise<void>((r) => socket!.once("close", () => r()));
    server.revoke(t);
    await closed;
    expect(socket!.destroyed).toBe(true);
  });
});
