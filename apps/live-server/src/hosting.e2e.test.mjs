import http from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostingGateway } from "../../cloud/src/hosting/gateway.ts";
import { serveMembers } from "../../cloud/src/hosting/members.ts";
import { openDoor } from "../../desktop/src/main/hosting/door.ts";
import { HostedConnection } from "../../desktop/src/main/hosting/hosted-connection.ts";
import { RelayLink } from "../../desktop/src/main/hosting/relay-link.ts";
import { startFakeSupabase } from "./fake-supabase.fixture.ts";
import { HOSTING_PATH } from "./hosting-relay.ts";
import { startLiveServer } from "./server.ts";
import { supabaseVerifier } from "./supabase-auth.ts";

// A hosted project seen by its members and by nobody else, the whole way: the door of each member's window, the app's connection, the real
// relay in the Live server, the hosting worker's end and its real gateway, and a real HTTP and WebSocket server as the project. Only Supabase
// is a stand-in, and `members` is what hosting_check would say.

const OWNER = "a0000000-0000-4000-8000-000000000001";
const FRIEND = "b0000000-0000-4000-8000-000000000002";
const STRANGER = "c0000000-0000-4000-8000-000000000003";

let supa, live, project, game, gateway, stopWorker, members, visits, port, cleanup, lines;

async function until(ok, what, ms = 8_000) {
  for (const end = Date.now() + ms; !(await ok()); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}
async function startLive() {
  live = await startLiveServer({ verifier: supabaseVerifier({ url: supa.url, publishableKey: "sb_publishable_test" }), port, host: "127.0.0.1" });
  port = live.port;
}
// A member's app with a window to the project.
async function member(user, { owner = OWNER, getToken = async () => supa.token(user), ...extra } = {}) {
  const connection = new HostedConnection({ url: `ws://127.0.0.1:${port}${HOSTING_PATH}`, getToken, ...extra });
  const door = await openDoor(`${user}/${owner}/game`, () => connection.open(owner, "game"));
  cleanup.push(() => (door.close(), connection.close()));
  const headers = { cookie: `${door.key.name}=${door.key.value}`, origin: door.origin };
  const get = (path) => new Promise((resolve, reject) => {
    http.get(`${door.origin}${path}`, { headers }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d)).on("end", () => resolve({ status: res.statusCode, body }));
    }).on("error", reject);
  });
  const play = (name) => {
    const ws = new WebSocket(`${door.origin.replace("http", "ws")}/play?name=${name}`, { headers });
    const got = [];
    ws.on("message", (d) => got.push(d.toString())).on("error", () => undefined);
    return { ws, got, closed: new Promise((r) => ws.on("close", (code, why) => r([code, why.toString()]))) };
  };
  return { connection, door, headers, get, play };
}

beforeEach(async () => {
  cleanup = [];
  lines = [];
  visits = [];
  port = 0;
  members = new Set([OWNER, FRIEND]);
  supa = await startFakeSupabase();
  project = http.createServer((req, res) => (visits.push(req.url), res.end(`one server, visit ${visits.length}`)));
  // A small multiplayer game: what one player says, everyone hears.
  game = new WebSocketServer({ server: project });
  game.on("connection", (ws, req) => {
    const name = new URL(req.url, "http://x").searchParams.get("name");
    ws.on("message", (d) => {
      if (d.toString() === "leave") return ws.close(4001, "you left");
      for (const c of game.clients) c.send(`${name}: ${d}`);
    });
  });
  await new Promise((r) => project.listen(0, "127.0.0.1", r));
  await startLive();
  gateway = new HostingGateway({
    routes: () => new Map([["game.hosted.test", { project: "k-game", kind: "container", upstream: { host: "127.0.0.1", port: project.address().port } }]]),
    ownerOf: () => OWNER,
    keyFor: (owner, id) => (owner === OWNER && id === "game" ? "k-game" : null),
    secret: "g".repeat(40),
    cacheMs: 0,
    check: async ({ user }) => ({ allow: members.has(user), epoch: 1, reason: "test" }),
  });
  const token = supa.workerToken("dev-hosting-1");
  stopWorker = serveMembers({ url: `ws://127.0.0.1:${port}${HOSTING_PATH}`, getToken: async () => token, gateway, log: (l) => lines.push(l), retryMs: 50 });
  await until(() => live.stats().hosting.worker, "the worker");
});
afterEach(async () => {
  for (const f of cleanup) f();
  stopWorker();
  await live.close();
  for (const c of game.clients) c.terminate();
  project.closeAllConnections();
  project.close();
  await supa.close();
});

describe("a hosted project inside the app", () => {
  it("is one and the same for its members, and closed to everyone else", async () => {
    const [owner, friend, stranger, liar] = await Promise.all([member(OWNER), member(FRIEND), member(STRANGER), member(FRIEND, { owner: FRIEND })]);
    expect(await owner.get("/a")).toEqual({ status: 200, body: "one server, visit 1" });
    expect(await friend.get("/b")).toEqual({ status: 200, body: "one server, visit 2" });
    expect((await stranger.get("/c")).status).toBe(403);
    expect((await liar.get("/d")).status).toBe(404);
    // Removed from the project: the next request is refused, with the app still connected.
    members.delete(FRIEND);
    expect((await friend.get("/e")).status).toBe(403);
    expect(visits).toEqual(["/a", "/b"]);
    // Its creator goes offline; the project runs on for the others.
    members.add(FRIEND);
    owner.connection.close();
    expect((await friend.get("/f")).body).toBe("one server, visit 3");
  });

  it("lets members play together, and ends it for one who is removed", async () => {
    const [owner, friend, stranger] = await Promise.all([member(OWNER), member(FRIEND), member(STRANGER)]);
    const [a, b, c] = [owner.play("ada"), friend.play("bo"), stranger.play("eve")];
    expect(await c.closed).toEqual([1006, ""]);
    await until(() => a.ws.readyState === WebSocket.OPEN && b.ws.readyState === WebSocket.OPEN, "the players");
    a.ws.send("hi");
    await until(() => b.got.length === 1, "the message");
    b.ws.send("hello");
    await until(() => a.got.length === 2, "the answer");
    expect([a.got, b.got]).toEqual([["ada: hi", "bo: hello"], ["ada: hi", "bo: hello"]]);
    members.delete(FRIEND);
    expect(await gateway.sweep()).toBe(1);
    expect((await b.closed)[0]).toBe(1006);
    // The project's own goodbye arrives as it said it.
    a.ws.send("leave");
    expect(await a.closed).toEqual([4001, "you left"]);
    await until(() => game.clients.size === 0, "everyone to have left");
  });

  it("stops asking the project for what a window no longer wants", async () => {
    let left = 0;
    project.removeAllListeners("request");
    project.on("request", (_req, res) => (res.write("on and on"), res.on("close", () => left++)));
    const m = await member(OWNER);
    await new Promise((resolve, reject) => {
      const r = http.get(`${m.door.origin}/stream`, { headers: m.headers }, (res) => res.once("data", () => (r.destroy(), resolve())));
      r.on("error", reject);
    });
    await until(() => left === 1, "the project to be let go");
  });

  it("comes back by itself after the Live server or the worker was away", async () => {
    const m = await member(OWNER);
    expect((await m.get("/")).status).toBe(200);
    await live.close();
    await until(async () => (await m.get("/")).status === 503, "the window to notice");
    await startLive();
    await until(() => live.stats().hosting.worker, "the worker again");
    expect((await m.get("/")).status).toBe(200);
    stopWorker();
    await until(() => !live.stats().hosting.worker, "the worker's end");
    expect(await m.get("/")).toMatchObject({ status: 503, body: expect.stringContaining("hosting server is not connected") });
    // What the worker said about it, once and without a token.
    expect(lines.filter((l) => l.includes("connected")).length).toBe(2);
    expect(lines.join("\n")).not.toMatch(/eyJ/);
  });

  it("asks a person who is not signed in to do so, and stays connected when the session is renewed", async () => {
    expect((await (await member(OWNER, { getToken: async () => null })).get("/")).body).toContain("Sign in");
    expect((await (await member(OWNER, { getToken: async () => supa.token(OWNER, -5) })).get("/")).body).toContain("Sign in");
    let token = supa.token(OWNER, 2);
    const m = await member(OWNER, { getToken: async () => token, pingMs: 200 });
    const a = m.play("ada");
    await until(() => a.ws.readyState === WebSocket.OPEN, "the player");
    token = supa.token(OWNER);
    await new Promise((r) => setTimeout(r, 2_300));
    a.ws.send("still here");
    await until(() => a.got.length === 1, "the message");
  });

  it("gives up on a server that does not answer", async () => {
    const silent = http.createServer();
    silent.on("upgrade", (_req, socket) => cleanup.push(() => socket.destroy()));
    await new Promise((r) => silent.listen(0, "127.0.0.1", r));
    cleanup.push(() => silent.close());
    const link = new RelayLink({ url: `ws://127.0.0.1:${silent.address().port}/`, as: "app", getToken: async () => "x", onBytes: () => undefined, onEnd: () => undefined, timeoutMs: 100 });
    await expect(link.ready).rejects.toThrow("no_answer");
  });
});
