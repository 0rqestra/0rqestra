import { randomBytes } from "node:crypto";
import http from "node:http";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_STREAMS, Tunnel, WINDOW } from "./tunnel";

// Two ends joined in memory, a turn of the event loop apart, as a connection would. `most` is the most bytes on their way at one time.
function joined(onStream: (s: Duplex, header: string) => void) {
  const state = { flying: 0, most: 0, ended: [] as string[] };
  const carry = (to: () => Tunnel) => (b: Buffer) => {
    state.flying += b.length;
    state.most = Math.max(state.most, state.flying);
    setImmediate(() => {
      state.flying -= b.length;
      to().receive(b);
    });
  };
  const app: Tunnel = new Tunnel({ send: carry(() => worker), onEnd: () => state.ended.push("app") });
  const worker: Tunnel = new Tunnel({ send: carry(() => app), onStream, onEnd: () => state.ended.push("worker") });
  return { app, worker, state };
}

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((f) => f()));

function served(handler: http.RequestListener) {
  const server = http.createServer(handler);
  const headers: string[] = [];
  const j = joined((s, header) => {
    headers.push(header);
    server.emit("connection", s);
  });
  cleanup.push(() => (j.app.close(), j.worker.close()));
  return { ...j, server, headers };
}
function ask(app: Tunnel, path: string, body?: Buffer): Promise<{ status: number; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ createConnection: () => app.open("p1"), path, method: body ? "POST" : "GET", headers: { host: "door" } }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts) }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}
async function until(ok: () => boolean): Promise<void> {
  for (const end = Date.now() + 5_000; !ok(); await new Promise((r) => setTimeout(r, 2))) if (Date.now() > end) throw new Error("timed out");
}

describe("the tunnel to a hosted project", () => {
  it("carries ordinary HTTP, many requests at once, and leaves nothing behind", async () => {
    const t = served((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (d: Buffer) => parts.push(d)).on("end", () => {
        res.writeHead(200, { "x-path": req.url });
        res.write(`${req.url} `);
        res.end(Buffer.concat(parts));
      });
    });
    const body = randomBytes(900_000);
    const [big, ...small] = await Promise.all([ask(t.app, "/up", body), ...Array.from({ length: MAX_STREAMS - 1 }, (_, i) => ask(t.app, `/${i}`))]);
    expect(big!.body.subarray(4).equals(body)).toBe(true);
    expect(small.map((r) => r.body.toString())).toEqual(Array.from({ length: MAX_STREAMS - 1 }, (_, i) => `/${i} `));
    expect(t.headers.every((h) => h === "p1")).toBe(true);
    await until(() => t.app.size === 0 && t.worker.size === 0);
  });

  it("carries a live connection both ways, and ends it at both ends", async () => {
    const t = served(() => undefined);
    let there: Duplex | null = null;
    t.server.on("upgrade", (_req, socket) => {
      there = socket;
      socket.write("HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n");
      socket.on("data", (d: Buffer) => socket.write(`echo ${d.toString()}`));
    });
    const s = t.app.open("p1");
    let got = "";
    s.on("data", (d: Buffer) => (got += d.toString()));
    s.write("GET /live HTTP/1.1\r\nhost: door\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n");
    await until(() => got.endsWith("\r\n\r\n"));
    s.write("one");
    await until(() => got.endsWith("echo one"));
    s.destroy();
    await until(() => there!.destroyed && t.app.size === 0 && t.worker.size === 0);
  });

  it("makes a sender wait for a slow reader, while the others go on", async () => {
    const big = randomBytes(6_000_000);
    const t = served((req, res) => void res.end(req.url === "/big" ? big : "small"));
    const slow = await new Promise<http.IncomingMessage>((resolve, reject) => http.get({ createConnection: () => t.app.open("p1"), path: "/big", headers: { host: "door" } }, resolve).on("error", reject));
    await new Promise((r) => setTimeout(r, 30));
    expect((await ask(t.app, "/small")).body.toString()).toBe("small");
    // Only the window was sent for the one that nobody reads.
    expect(t.state.most).toBeLessThan(WINDOW + 10_000);
    const parts: Buffer[] = [];
    for await (const d of slow) parts.push(d as Buffer);
    expect(Buffer.concat(parts).equals(big)).toBe(true);
    expect(t.state.most).toBeLessThan(WINDOW + 10_000);
  });

  it("gives the whole answer when the project answers without reading the request", async () => {
    const answer = randomBytes(700_000);
    const t = served((_req, res) => {
      res.writeHead(413, { connection: "close" });
      res.end(answer);
    });
    const r = await ask(t.app, "/up", randomBytes(3_000_000));
    expect(r.status).toBe(413);
    expect(r.body.equals(answer)).toBe(true);
    await until(() => t.app.size === 0 && t.worker.size === 0);
  });

  it("ends everything on it when it is closed", async () => {
    const t = served(() => undefined);
    const waiting = ask(t.app, "/never").catch((e: Error) => e.message);
    await until(() => t.worker.size === 1);
    t.app.close();
    t.worker.close();
    expect(await waiting).toMatch(/hang up|closed/);
    expect(() => t.app.open("p1")).toThrow("closed");
    expect([t.app.size, t.worker.size]).toEqual([0, 0]);
  });

  it("ends the tunnel, and keeps nothing, when the other side breaks the rules", () => {
    const frame = (type: number, id: number, body = Buffer.alloc(0)) => {
      const head = Buffer.alloc(5);
      head[0] = type;
      head.writeUInt32BE(id, 1);
      return Buffer.concat([head, body]);
    };
    const credit = (n: number) => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(n);
      return b;
    };
    const breaks: [string, Buffer[]][] = [
      ["more than the window", [frame(1, 1), ...Array.from({ length: 5 }, () => frame(2, 1, Buffer.alloc(WINDOW / 4)))]],
      ["leave to send without end", [frame(1, 1), frame(5, 1, credit(WINDOW))]],
      ["a number used again", [frame(1, 2), frame(1, 2)]],
      ["a frame that is none", [frame(9, 1)]],
      ["too short", [Buffer.from([1, 0])]],
    ];
    for (const [what, frames] of breaks) {
      const ended: string[] = [];
      const t = new Tunnel({ send: () => undefined, onStream: (s) => void s.on("error", () => undefined), onEnd: () => ended.push(what) });
      for (const f of frames) t.receive(f);
      expect([ended, t.size], what).toEqual([[what], 0]);
    }
    // One stream too many is refused on its own.
    const sent: Buffer[] = [];
    const t = new Tunnel({ send: (b) => sent.push(b), onStream: () => undefined, onEnd: () => undefined });
    for (let i = 1; i <= MAX_STREAMS + 1; i++) t.receive(frame(1, i));
    expect(t.size).toBe(MAX_STREAMS);
    expect(sent).toEqual([frame(4, MAX_STREAMS + 1)]);
    // Bytes for a stream that is gone are nobody's.
    t.receive(frame(2, 9_999, Buffer.from("late")));
    expect(t.size).toBe(MAX_STREAMS);
    // The side that only opens streams takes none.
    const ended: string[] = [];
    new Tunnel({ send: () => undefined, onEnd: () => ended.push("app") }).receive(frame(1, 1));
    expect(ended).toEqual(["app"]);
  });
});
