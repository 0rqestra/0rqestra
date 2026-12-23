import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startFakeSupabase, type FakeSupabase } from "./fake-supabase.fixture.js";
import { HOSTING_PATH, type HostingRelayOptions } from "./hosting-relay.js";
import { startLiveServer, type LiveServer, type LiveServerOptions } from "./server.js";
import { supabaseVerifier } from "./supabase-auth.js";

// The meeting place of the app and the hosting worker, over real sockets, with the real Supabase verifier talking HTTP to a stand-in Supabase.

const ALICE = "a0000000-0000-4000-8000-000000000001";
const BOB = "b0000000-0000-4000-8000-000000000002";
type Frame = Record<string, unknown> & { type: string };

class Peer {
  frames: Frame[] = [];
  bytes: Buffer[] = [];
  closed: string | null = null;
  private constructor(readonly ws: WebSocket) {
    ws.on("message", (d: Buffer, binary) => void (binary ? this.bytes.push(d) : this.frames.push(JSON.parse(d.toString()) as Frame)));
    ws.on("close", (_code, reason) => (this.closed = reason.toString() || "closed"));
    ws.on("error", () => undefined);
  }
  static async open(port: number): Promise<Peer> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${HOSTING_PATH}`);
    const p = new Peer(ws);
    await new Promise<void>((resolve, reject) => ws.once("open", () => resolve()).once("error", reject));
    return p;
  }
  send(frame: unknown): void {
    this.ws.send(JSON.stringify(frame));
  }
  async frame(type: string): Promise<Frame> {
    await until(() => this.frames.some((f) => f.type === type) || this.closed !== null, `${type} (closed: ${this.closed})`);
    const at = this.frames.findIndex((f) => f.type === type);
    if (at < 0) throw new Error(`closed (${this.closed}) before ${type}`);
    return this.frames.splice(at, 1)[0]!;
  }
  async ended(): Promise<string> {
    await until(() => this.closed !== null, "the end");
    return this.closed!;
  }
}

async function until(ok: () => boolean, what: string, ms = 5_000): Promise<void> {
  for (const end = Date.now() + ms; !ok(); await new Promise((r) => setTimeout(r, 5))) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}
const tagged = (channel: number, text: string) => Buffer.concat([Buffer.from([channel >>> 24, (channel >>> 16) & 255, (channel >>> 8) & 255, channel & 255]), Buffer.from(text)]);

let supa: FakeSupabase;
let server: LiveServer;
let peers: Peer[];
let logs: string[];

async function start(hosting: Partial<HostingRelayOptions> = {}, extra: Partial<LiveServerOptions> = {}) {
  server = await startLiveServer({
    verifier: supabaseVerifier({ url: supa.url, publishableKey: "sb_publishable_test" }),
    port: 0,
    host: "127.0.0.1",
    logger: (level, msg, fields) => logs.push(JSON.stringify({ level, msg, ...fields })),
    hosting,
    ...extra,
  });
}
async function peer(as: "app" | "worker", token: string): Promise<Peer> {
  const p = await Peer.open(server.port);
  peers.push(p);
  p.send({ type: "auth", token, as });
  return p;
}
async function worker(id = "dev-hosting-1"): Promise<Peer> {
  const p = await peer("worker", supa.workerToken(id));
  await p.frame("ready");
  return p;
}
async function app(user: string): Promise<Peer> {
  const p = await peer("app", supa.token(user));
  await p.frame("ready");
  return p;
}

beforeEach(async () => {
  supa = await startFakeSupabase();
  peers = [];
  logs = [];
});
afterEach(async () => {
  for (const p of peers) p.ws.terminate();
  await server?.close();
  await supa.close();
});

describe("the hosting relay", () => {
  it("tells the worker who came, passes bytes both ways, and never mixes two apps", async () => {
    await start();
    const w = await worker();
    const a = await app(ALICE);
    const b = await app(BOB);
    const opened = [await w.frame("open"), await w.frame("open")];
    expect(opened.map((f) => f.user)).toEqual([ALICE, BOB]);
    const [ca, cb] = opened.map((f) => f.channel as number) as [number, number];
    expect(ca).not.toBe(cb);

    a.ws.send(Buffer.from("from alice"));
    b.ws.send(Buffer.from("from bob"));
    await until(() => w.bytes.length === 2, "both apps' bytes");
    expect(w.bytes.map((x) => x.toString("latin1")).sort()).toEqual([tagged(ca, "from alice"), tagged(cb, "from bob")].map((x) => x.toString("latin1")).sort());

    w.ws.send(tagged(cb, "to bob"));
    w.ws.send(tagged(ca, "to alice"));
    w.ws.send(tagged(9_999, "to nobody"));
    await until(() => a.bytes.length === 1 && b.bytes.length === 1, "the answers");
    expect([a.bytes[0]!.toString(), b.bytes[0]!.toString()]).toEqual(["to alice", "to bob"]);

    a.ws.close();
    expect(await w.frame("gone")).toMatchObject({ channel: ca });
    w.send({ type: "drop", channel: cb });
    expect(await b.ended()).toBe("dropped");
  });

  it("takes the person from Supabase, never from what the app says", async () => {
    await start();
    const w = await worker();
    const a = await Peer.open(server.port);
    peers.push(a);
    a.send({ type: "auth", token: supa.token(BOB), as: "app", user: ALICE });
    expect((await w.frame("open")).user).toBe(BOB);
    const forged = `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify({ sub: ALICE, exp: 9_999_999_999 })).toString("base64url")}.x`;
    expect(await (await peer("app", forged)).ended()).toBe("invalid_session");
    expect(await (await peer("app", supa.token(ALICE, -5))).ended()).toBe("session_expired");
  });

  it("lets only a registered hosting worker answer for the projects", async () => {
    await start();
    expect(await (await peer("worker", supa.token(ALICE))).ended()).toBe("invalid_session");
    supa.revokeWorker("old-worker");
    expect(await (await peer("worker", supa.workerToken("old-worker"))).ended()).toBe("invalid_session");
    await worker();
    expect(await (await peer("worker", supa.workerToken("someone-else"))).ended()).toBe("another_worker");
  });

  it("says that the worker is offline, and ends its apps when it goes", async () => {
    await start();
    expect(await (await peer("app", supa.token(ALICE))).ended()).toBe("worker_offline");
    const w = await worker();
    const a = await app(ALICE);
    w.ws.close();
    expect(await a.ended()).toBe("worker_offline");
    // The same worker again, before its old connection is known to be dead: the new one takes over.
    const first = await worker();
    await worker();
    expect(await first.ended()).toBe("replaced");
    await app(ALICE);
  });

  it("is not there on the commercial server", async () => {
    await start({}, { environment: "commercial" });
    await expect(Peer.open(server.port)).rejects.toThrow("404");
  });

  it("ends with the session, unless a renewed one for the same person came in time", async () => {
    await start({ recheckMs: 100 });
    const w = await worker();
    const short = await peer("app", supa.token(ALICE, 2));
    const renewed = await peer("app", supa.token(BOB, 2));
    await renewed.frame("ready");
    renewed.send({ type: "auth", token: supa.token(BOB), as: "app" });
    await renewed.frame("ready");
    expect(await short.ended()).toBe("session_expired");
    renewed.ws.send(Buffer.from("still here"));
    await until(() => w.bytes.length === 1, "bytes after the renewal");
    renewed.send({ type: "auth", token: supa.token(ALICE), as: "app" });
    expect(await renewed.ended()).toBe("identity_changed");

    const out = supa.token(ALICE);
    const a = await peer("app", out);
    await a.frame("ready");
    supa.signOut(out);
    expect(await a.ended()).toBe("invalid_session");
    supa.revokeWorker("dev-hosting-1");
    expect(await w.ended()).toBe("invalid_session");
  });

  it("refuses anything before the sign-in, and someone who never signs in", async () => {
    await start({ authTimeoutMs: 150 });
    const early = await Peer.open(server.port);
    const quiet = await Peer.open(server.port);
    peers.push(early, quiet);
    early.ws.send(Buffer.from("bytes first"));
    expect(await early.ended()).toBe("not_authenticated");
    expect(await quiet.ended()).toBe("auth_timeout");
  });

  it("asks Supabase once about a connection that sent many bad sign-ins", async () => {
    await start();
    const p = await Peer.open(server.port);
    peers.push(p);
    for (let i = 0; i < 50; i += 1) p.send({ type: "auth", token: `not-a-token-${i}`, as: "app" });
    expect(await p.ended()).toBe("invalid_session");
    await new Promise((r) => setTimeout(r, 200));
    expect(supa.requests.length).toBe(1);
  });

  it("has a limit for each person, for all, and for a day's traffic", async () => {
    await start({ maxPerUser: 2, maxApps: 3, dailyBytes: 1_000 });
    const w = await worker();
    const a = await app(ALICE);
    await app(ALICE);
    expect(await (await peer("app", supa.token(ALICE))).ended()).toBe("too_many");
    await app(BOB);
    expect(await (await peer("app", supa.token(BOB))).ended()).toBe("too_many");
    a.ws.send(Buffer.alloc(900));
    await until(() => w.bytes.length === 1, "the first bytes");
    a.ws.send(Buffer.alloc(200));
    expect(await a.ended()).toBe("daily_limit");
    expect(await (await peer("app", supa.token(ALICE))).ended()).toBe("daily_limit");
  });

  it("drops an app that does not read, and makes a fast sender wait for the worker, without keeping their bytes", async () => {
    await start({ appBufferBytes: 1_000_000, workerBufferBytes: 1_000_000 });
    const w = await worker();
    const slow = await app(ALICE);
    const other = await app(BOB);
    const cs = (await w.frame("open")).channel as number;
    const co = (await w.frame("open")).channel as number;
    slow.ws.pause();
    const chunk = Buffer.alloc(60_000, 1);
    for (let i = 0; i < 400; i++) w.ws.send(Buffer.concat([tagged(cs, ""), chunk]));
    expect((await w.frame("gone")).channel).toBe(cs);
    w.ws.send(tagged(co, "hello"));
    await until(() => other.bytes.length === 1, "the other app's bytes");

    // Now the worker stops reading while an app sends 24 MB: nothing is lost, and the relay holds only a little at a time.
    w.ws.pause();
    for (let i = 0; i < 400; i++) other.ws.send(chunk);
    let most = 0;
    for (let i = 0; i < 40; i++) {
      most = Math.max(most, server.stats().hosting!.waiting);
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThan(2_000_000);
    w.ws.resume();
    await until(() => w.bytes.reduce((n, x) => n + x.length - 4, 0) === 400 * chunk.length, "everything");
    expect(other.closed).toBe(null);
  });

  it("says in the health answer whether the worker is there, and writes no token to the log", async () => {
    await start();
    const health = async () => (await (await fetch(`http://127.0.0.1:${server.port}/healthz`)).json()) as { hostingWorker?: boolean };
    expect((await health()).hostingWorker).toBe(false);
    const token = supa.workerToken("dev-hosting-1");
    await (await peer("worker", token)).frame("ready");
    expect((await health()).hostingWorker).toBe(true);
    await app(ALICE);
    expect(logs.join("\n")).toContain(ALICE);
    expect(logs.join("\n")).not.toContain(token.split(".")[2]);
  });
});
