import http from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostingGateway } from "../../cloud/src/hosting/gateway.ts";
import { serveMembers } from "../../cloud/src/hosting/members.ts";
import { RelayLink } from "../../desktop/src/main/hosting/relay-link.ts";
import { Tunnel } from "../../desktop/src/main/hosting/tunnel.ts";
import { startFakeSupabase } from "./fake-supabase.fixture.ts";
import { HOSTING_PATH } from "./hosting-relay.ts";
import { startLiveServer } from "./server.ts";
import { supabaseVerifier } from "./supabase-auth.ts";

// A hosted project seen by its members and by nobody else, the whole way: an app's end of the tunnel, the real relay in the Live server, the
// hosting worker's end and its real gateway, and a real HTTP server as the project. Only Supabase is a stand-in, and `members` is what
// hosting_check would say.

const OWNER = "a0000000-0000-4000-8000-000000000001";
const FRIEND = "b0000000-0000-4000-8000-000000000002";
const STRANGER = "c0000000-0000-4000-8000-000000000003";
const HEADER = JSON.stringify({ owner: OWNER, project: "game" });

let supa, live, project, gateway, stopWorker, members, visits, port, cleanup, lines;

async function until(ok, what, ms = 8_000) {
  for (const end = Date.now() + ms; !(await ok()); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}
async function startLive() {
  live = await startLiveServer({ verifier: supabaseVerifier({ url: supa.url, publishableKey: "sb_publishable_test" }), port, host: "127.0.0.1" });
  port = live.port;
}
// An app's end, as a member's computer has it.
async function member(user, token = supa.token(user), extra = {}) {
  const ended = [];
  const tunnel = new Tunnel({ send: (b) => link.send(b), onEnd: () => link.close() });
  const link = new RelayLink({ url: `ws://127.0.0.1:${port}${HOSTING_PATH}`, as: "app", getToken: async () => token, onBytes: (b) => tunnel.receive(b), onEnd: (why) => (ended.push(why), tunnel.close()), ...extra });
  cleanup.push(() => link.close());
  await link.ready;
  const get = (path, header = HEADER) => new Promise((resolve, reject) => {
    http.get({ createConnection: () => tunnel.open(header), path, headers: { host: "127.0.0.1:20001" } }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d)).on("end", () => resolve({ status: res.statusCode, body }));
    }).on("error", reject);
  });
  return { link, tunnel, get, ended };
}

beforeEach(async () => {
  cleanup = [];
  lines = [];
  visits = [];
  port = 0;
  members = new Set([OWNER, FRIEND]);
  supa = await startFakeSupabase();
  project = http.createServer((req, res) => (visits.push(req.url), res.end(`one server, visit ${visits.length}`)));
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
  project.close();
  await supa.close();
});

describe("a hosted project inside the app", () => {
  it("is one and the same for its members, and closed to everyone else", async () => {
    const [owner, friend, stranger] = await Promise.all([OWNER, FRIEND, STRANGER].map((u) => member(u)));
    expect(await owner.get("/a")).toEqual({ status: 200, body: "one server, visit 1" });
    expect(await friend.get("/b")).toEqual({ status: 200, body: "one server, visit 2" });
    expect((await stranger.get("/c")).status).toBe(403);
    expect((await friend.get("/d", JSON.stringify({ owner: FRIEND, project: "game" }))).status).toBe(404);
    // Removed from the project: the next request is refused, with the app still connected.
    members.delete(FRIEND);
    expect((await friend.get("/e")).status).toBe(403);
    expect(visits).toEqual(["/a", "/b"]);
    // Its creator goes offline; the project runs on for the others.
    members.add(FRIEND);
    owner.link.close();
    expect((await friend.get("/f")).body).toBe("one server, visit 3");
  });

  it("comes back by itself after the Live server or the worker was away", async () => {
    const before = await member(OWNER);
    await live.close();
    await until(() => before.ended.length === 1, "the app's end");
    await startLive();
    await until(() => live.stats().hosting.worker, "the worker again");
    expect((await (await member(OWNER)).get("/")).status).toBe(200);
    stopWorker();
    await until(() => !live.stats().hosting.worker, "the worker's end");
    await expect(member(OWNER)).rejects.toThrow("worker_offline");
    // What it said about it, once and without a token.
    expect(lines.filter((l) => l.includes("connected")).length).toBe(2);
    expect(lines.join("\n")).not.toMatch(/eyJ/);
  });

  it("gives up on a connection that does not answer, and hands over a renewed session", async () => {
    await expect(member(OWNER, null)).rejects.toThrow("not_signed_in");
    await expect(member(OWNER, supa.token(OWNER, -5))).rejects.toThrow("session_expired");
    const tokens = [supa.token(OWNER, 2), supa.token(OWNER)];
    const m = await member(OWNER, null, { getToken: async () => tokens[0], pingMs: 200 });
    tokens.shift();
    await new Promise((r) => setTimeout(r, 2_300));
    expect(m.ended).toEqual([]);
    expect((await m.get("/")).status).toBe(200);

    const silent = http.createServer();
    silent.on("upgrade", (_req, socket) => cleanup.push(() => socket.destroy()));
    await new Promise((r) => silent.listen(0, "127.0.0.1", r));
    cleanup.push(() => silent.close());
    const link = new RelayLink({ url: `ws://127.0.0.1:${silent.address().port}/`, as: "app", getToken: async () => "x", onBytes: () => undefined, onEnd: () => undefined, timeoutMs: 100 });
    await expect(link.ready).rejects.toThrow("no_answer");
  });
});
