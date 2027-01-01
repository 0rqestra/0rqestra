import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openPreviewServer, previewAuthority, readOriginKey, writeOriginKey, type PreviewServer } from "./preview-server.js";

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

async function app(): Promise<{ port: number; asked: http.IncomingHttpHeaders[] }> {
  const asked: http.IncomingHttpHeaders[] = [];
  const server = http.createServer();
  server.on("upgrade", (req, socket) => { asked.push(req.headers); socket.on("error", () => undefined); socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello"); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => { server.close(); server.closeAllConnections(); });
  return { port: (server.address() as AddressInfo).port, asked };
}

async function preview(appPort: number | null = null): Promise<{ server: PreviewServer; host: string; seen: Request[] }> {
  let host = "";
  const seen: Request[] = [];
  const server = await openPreviewServer({
    knows: (a) => a === host,
    appPort: () => appPort,
    respond: (request) => {
      seen.push(request);
      return new Response("secret page", { headers: [["set-cookie", "a=1; Domain=localhost; Path=/"], ["set-cookie", "b=2"]] });
    },
  });
  host = previewAuthority("s".repeat(64), "pabc", server.port);
  closers.push(() => server.close());
  return { server, host, seen };
}

const ask = (port: number, headers: Record<string, string>, options: http.RequestOptions = {}) => new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
  http.request({ host: "127.0.0.1", port, path: "/x?y=1", headers, ...options }, (res) => {
    let body = "";
    res.on("data", (c) => (body += c));
    res.on("end", () => resolve({ status: res.statusCode!, body, headers: res.headers }));
  }).on("error", reject).end();
});

// What comes back on a socket until it closes, or until `until` has come.
const socket = (port: number, request: string, until = "hello") => new Promise<string>((resolve) => {
  let got = "";
  const s = net.connect(port, "127.0.0.1", () => s.write(request));
  s.on("data", (c) => { got += c; if (got.includes(until)) s.destroy(); }).on("error", () => undefined).on("close", () => resolve(got));
});
const upgradeTo = (host: string, origin: string) => `GET /ws HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: ${crypto.randomBytes(16).toString("base64")}\r\n\r\n`;

describe("the preview's server", () => {
  it("answers only its own authorities, so knowing the port is not enough", async () => {
    const { server, host, seen } = await preview();
    expect(host).toMatch(new RegExp(`^p[0-9a-f]{32}\\.localhost:${server.port}$`));
    for (const wrong of [`127.0.0.1:${server.port}`, `localhost:${server.port}`, `pabc.localhost:${server.port}`, host.replace(/:\d+$/, ""), `x${host}`]) {
      const got = await ask(server.port, { host: wrong });
      expect([got.status, got.body], wrong).toEqual([403, "Open this preview from Orqestra."]);
    }
    expect(seen).toHaveLength(0);
    const ok = await ask(server.port, { host, "accept-encoding": "zstd" });
    expect([ok.status, ok.body]).toEqual([200, "secret page"]);
    expect(ok.headers["set-cookie"]).toEqual(["a=1; Path=/", "b=2"]);
    expect(seen[0]!.url).toBe(`http://${host}/x?y=1`);
    expect(seen[0]!.headers.get("accept-encoding")).toBeNull();
  });

  it("serves no service worker, which would answer without the preview's rules", async () => {
    const { server, host } = await preview();
    for (const extra of [{ "service-worker": "script" }, { "sec-fetch-dest": "serviceworker" }] as Record<string, string>[]) expect((await ask(server.port, { host, ...extra })).status).toBe(403);
  });

  it("holds the same port on ::1, so no other program answers for *.localhost there", async () => {
    const { server } = await preview();
    const other = net.createServer();
    const error = await new Promise<NodeJS.ErrnoException | null>((r) => { other.once("error", r); other.listen(server.port, "::1", () => r(null)); });
    other.close();
    expect(["EADDRINUSE", "EADDRNOTAVAIL", "EAFNOSUPPORT"]).toContain(error?.code);
  });

  it("takes another port when the one from last time is busy", async () => {
    const first = await preview();
    const second = await openPreviewServer({ knows: () => false, appPort: () => null, respond: () => new Response() }, first.server.port);
    closers.push(() => second.close());
    expect(second.port).not.toBe(first.server.port);
  });

  it("passes a WebSocket to the app, from the preview's own page only", async () => {
    const running = await app();
    const { server, host } = await preview(running.port);
    expect(await socket(server.port, upgradeTo(host, `http://${host}`))).toContain("101 Switching Protocols");
    expect(running.asked[0]).toMatchObject({ host: `127.0.0.1:${running.port}`, origin: `http://127.0.0.1:${running.port}` });
    for (const [h, o] of [[host, "http://evil.example"], [host, "null"], [`127.0.0.1:${server.port}`, `http://127.0.0.1:${server.port}`]]) {
      expect(await socket(server.port, upgradeTo(h!, o!))).toContain("403 Forbidden");
    }
    expect(running.asked).toHaveLength(1);
  });

  it("opens no socket for a page with no running app, and ends them when the app stops", async () => {
    const none = await preview(null);
    expect(await socket(none.server.port, upgradeTo(none.host, `http://${none.host}`))).toContain("403 Forbidden");
    const running = await app();
    const { server, host } = await preview(running.port);
    const ended = socket(server.port, upgradeTo(host, `http://${host}`), "never");
    while (!running.asked.length) await new Promise((r) => setTimeout(r, 10));
    server.drop(host);
    expect(await ended).not.toContain("403");
  });

  it("keeps the key to the origins between runs, readable by this user only", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "preview-key-"));
    const file = path.join(dir, "preview-origin.json");
    const made = readOriginKey(file);
    expect(made).toMatchObject({ port: 0 });
    writeOriginKey(file, { secret: made.secret, port: 50123 });
    expect(readOriginKey(file)).toEqual({ secret: made.secret, port: 50123 });
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o077).toBe(0);
    fs.writeFileSync(file, '{"secret":"guess","port":80}');
    expect(readOriginKey(file).secret).toMatch(/^[0-9a-f]{64}$/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
