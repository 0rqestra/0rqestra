// The checks of a version that has started: the built-in ones (it answers, everything its page loads is there) and the project's own
// acceptance criteria in orqestra.verify.json, run against a real server over HTTP and WebSocket with clients that share nothing.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { checkApp, type AppBrowser } from "./app-checks";
import { CHROME, runLocally } from "./browser-local.testing";
// @ts-expect-error: a plain JavaScript example, shipped to projects as it is.
import { createServer } from "../../examples/lobby-game/server.mjs";

const stop: (() => void)[] = [];
afterEach(() => { for (const f of stop.splice(0).reverse()) f(); });

const listen = async (server: http.Server) => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  stop.push(() => { server.closeAllConnections(); server.close(); });
  return (server.address() as AddressInfo).port;
};
const project = (files: Record<string, string>) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-checks-"));
  stop.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
};
const spec = (...criteria: object[]) => ({ "orqestra.verify.json": JSON.stringify({ criteria }) });
const lobby = async (files: Record<string, string> = {}, browser?: (port: number) => AppBrowser) => {
  const port = await listen(createServer({ scoresFile: undefined }) as http.Server);
  return checkApp({ target: { kind: "container", host: "127.0.0.1", port }, dir: project(files), ...(browser ? { browser: browser(port) } : {}) });
};
const chromium = (port: number): AppBrowser => (input) => runLocally({ ...input, origin: `http://127.0.0.1:${port}`, root: null, budgetMs: 60_000 });
// The criteria the example ships with, which an agent's project can follow.
const EXAMPLE = path.resolve(__dirname, "../../examples/lobby-game/orqestra.verify.json");
const multiplayer = { "orqestra.verify.json": fs.readFileSync(EXAMPLE, "utf8") };

describe("checking a version that has started", () => {
  it("plays the lobby game with two players and a third, as the example's criteria say", async () => {
    const r = await lobby(multiplayer);
    // Without a browser the criterion that needs one waits, and the version is not called verified.
    expect(r.checks.filter((c) => c.status !== "passed").map((c) => [c.id, c.status])).toEqual([["in-the-browser", "waiting"]]);
    expect(r.state).toBe("waiting");
    expect(r.checks.map((c) => c.id)).toEqual(["app-home", "app-assets", "join-by-code", "play-in-sync", "reconnect", "lobbies-apart", "in-the-browser"]);
  }, 20_000);

  it.skipIf(!CHROME)("plays the example in a real browser too, and finds no errors on its page", async () => {
    const r = await lobby(multiplayer, chromium);
    expect(r.checks.filter((c) => c.status !== "passed")).toEqual([]);
    expect(r.checks.map((c) => c.id)).toContain("app-console");
    expect(r.state).toBe("passed");
  }, 100_000);

  it("fails a criterion at the step that went wrong, with what came back", async () => {
    const r = await lobby(spec({ id: "guests", title: "Anyone may act", steps: [{ client: "eve", request: "POST /api/act", body: { type: "create" } }] }));
    expect(r.state).toBe("failed");
    expect(r.checks.at(-1)).toMatchObject({ id: "guests", status: "failed", required: true });
    expect(r.checks.at(-1)!.detail).toContain('Step 1 (eve POST /api/act): status 401 {"error":"Join again."}');
  });

  it("reports a page that loads a file which is not there", async () => {
    const root = project({ "index.html": '<link rel="stylesheet" href="style.css"><script type="module" src="./app.js"></script>', "app.js": "export {}" });
    const r = await checkApp({ target: { kind: "files", root }, dir: root });
    expect(r.state).toBe("failed");
    expect(r.checks.find((c) => c.id === "app-assets")).toMatchObject({ status: "failed", detail: "style.css: status 404." });
  });

  it("compares lists and objects by what they hold, and finds a text in a list", async () => {
    const port = await listen(http.createServer((_req, res) => res.writeHead(200, { "content-type": "application/json" }).end('{"notes":["milk","rye bread"],"who":{"name":"Ann","tags":["a"]}}')));
    const note = (id: string, expect: object) => ({ id, title: id, steps: [{ client: "ann", request: "GET /api", expect }] });
    const r = await checkApp({ target: { kind: "container", host: "127.0.0.1", port }, dir: project(spec(
      note("holds", { notes: { contains: "milk" } }), note("part", { notes: { contains: "bread" } }), note("same", { who: { name: "Ann", tags: ["a"] } }),
      note("lacks", { notes: { contains: "eggs" } }), note("differs", { who: { name: "Ann", tags: [] } }),
    )) });
    expect(Object.fromEntries(r.checks.filter((c) => !c.id.startsWith("app-")).map((c) => [c.id, c.status]))).toEqual({ holds: "passed", part: "passed", same: "passed", lacks: "failed", differs: "failed" });
  });

  // A state message with a list of players: a check names the fields one of them must have.
  it("finds one object in a list by its fields, all of them on the same item", async () => {
    const state = { players: [{ slot: 1, name: "Ann", pos: { x: 0, y: 0 } }, { slot: 2, name: "Bo", pos: { x: 5, y: 0 } }], tags: ["[object Object]"], log: "[object Object]", ids: [2] };
    const port = await listen(http.createServer((_req, res) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(state))));
    const has = (id: string, path: string, wanted: unknown) => ({ id, title: id, steps: [{ client: "a", request: "GET /api", expect: { [path]: { contains: wanted } } }] });
    const r = await checkApp({ target: { kind: "container", host: "127.0.0.1", port }, dir: project(spec(
      has("one-field", "players", { slot: 2 }), has("two-fields", "players", { slot: 2, name: "Bo" }), has("dot-path", "players", { "pos.x": 5 }),
      has("across-items", "players", { slot: 1, name: "Bo" }), has("wrong-type", "players", { slot: "2" }), has("missing", "players", { score: 0 }),
      has("part-of-value", "players", { name: "B" }), has("part-of-object", "players", { pos: { x: 5 } }), has("empty", "players", {}),
      has("not-objects", "ids", { length: 0 }), has("not-as-text", "tags", { slot: 2 }), has("not-in-a-text", "log", { slot: 2 }),
    )) });
    const holds = ["one-field", "two-fields", "dot-path"];
    for (const c of r.checks.filter((c) => !c.id.startsWith("app-"))) expect([c.id, c.status]).toEqual([c.id, holds.includes(c.id) ? "passed" : "failed"]);
  });

  it("waits for a player in a socket's state by a value saved before", async () => {
    const server = http.createServer((_req, res) => res.writeHead(200, { "content-type": "text/plain" }).end("ok"));
    const sockets = new WebSocketServer({ server });
    sockets.on("connection", (s) => {
      s.send(JSON.stringify({ you: "p7" }));
      s.send(JSON.stringify({ players: [{ id: "p1", slot: 1 }, { id: "p7", slot: 2 }] }));
    });
    stop.push(() => sockets.close());
    const port = await listen(server);
    const dir = project(spec({ id: "seat", title: "The second seat", steps: [{ client: "a", socket: "/ws" }, { client: "a", wait: { you: { exists: true } }, save: { me: "you" } }, { client: "a", wait: { players: { contains: { id: "${me}", slot: 2 } } } }] }));
    const r = await checkApp({ target: { kind: "container", host: "127.0.0.1", port }, dir });
    expect(r.checks.at(-1)).toMatchObject({ id: "seat", status: "passed" });
  });

  it("talks to a WebSocket server", async () => {
    const server = http.createServer((_req, res) => res.writeHead(200, { "content-type": "text/plain" }).end("ok"));
    const sockets = new WebSocketServer({ server });
    sockets.on("connection", (s) => { s.send(JSON.stringify({ joined: true })); s.on("message", (m) => s.send(String(m))); });
    stop.push(() => sockets.close());
    const port = await listen(server);
    const dir = project(spec({ id: "echo", title: "Messages come back", steps: [{ client: "a", socket: "/ws" }, { client: "a", wait: { joined: true } }, { client: "a", send: { say: "hi" } }, { client: "a", wait: { say: "hi" } }] }));
    const r = await checkApp({ target: { kind: "container", host: "127.0.0.1", port }, dir });
    expect(r.checks.at(-1)).toMatchObject({ id: "echo", status: "passed" });
  });

  // The checks run inside the worker, on a server it shares with others: an app must not be able to fill its memory.
  it("fails an app that sends a message too large to hold, over a socket or a stream", async () => {
    const server = http.createServer((req, res) => {
      if (req.url !== "/events") return void res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      res.writeHead(200, { "content-type": "text/event-stream" }).on("error", () => undefined);
      res.write(`data: ${JSON.stringify({ ready: true, big: "x".repeat(2_000_000) })}\n`);
    });
    const sockets = new WebSocketServer({ server });
    sockets.on("connection", (s) => { s.on("error", () => undefined); s.send(JSON.stringify({ ready: true, big: "x".repeat(2_000_000) })); });
    const port = await listen(server);
    const r = await checkApp({
      target: { kind: "container", host: "127.0.0.1", port },
      dir: project(spec(
        { id: "socket", title: "A huge message", steps: [{ client: "a", socket: "/ws" }, { client: "a", wait: { ready: true }, timeoutMs: 1500 }] },
        { id: "stream", title: "A huge line", steps: [{ client: "a", stream: "/events" }, { client: "a", wait: { ready: true }, timeoutMs: 1500 }] },
      )),
    });
    for (const id of ["socket", "stream"]) expect(r.checks.find((c) => c.id === id)).toMatchObject({ status: "failed", detail: expect.stringContaining("too large to check") });
  }, 20_000);

  it("keeps the newest messages of an app that sends many, and does not wait for it to fall silent", async () => {
    const server = http.createServer((_req, res) => res.writeHead(200, { "content-type": "text/plain" }).end("ok"));
    const sockets = new WebSocketServer({ server });
    const timers: NodeJS.Timeout[] = [];
    stop.push(() => timers.forEach(clearInterval));
    sockets.on("connection", (s) => {
      for (let i = 0; i < 700; i++) s.send(JSON.stringify({ tick: i }));
      s.send(JSON.stringify({ tick: 700, done: true }));
      // Then a game loop that never pauses.
      let tick = 700;
      timers.push(setInterval(() => s.send(JSON.stringify({ tick: ++tick, done: true })), 40));
    });
    const port = await listen(server);
    const started = Date.now();
    const r = await checkApp({
      target: { kind: "container", host: "127.0.0.1", port },
      dir: project(spec({ id: "loop", title: "The state is sent all the time", steps: [{ client: "a", socket: "/ws" }, { client: "a", wait: { done: true } }, { client: "a", latest: { done: true } }] })),
    });
    expect(r.checks.find((c) => c.id === "loop")).toMatchObject({ status: "passed" });
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 30_000);

  it("waits for a person for what it cannot check itself, and says so", async () => {
    const r = await lobby(spec({ id: "looks", title: "It looks right", manual: true }));
    expect(r.state).toBe("waiting");
    expect(r.checks.at(-1)).toMatchObject({ id: "looks", status: "waiting" });
  });

  it("gives the browser criteria to the browser, fails on page errors, and waits when there is no browser", async () => {
    const asked: unknown[] = [];
    const ui = spec({ id: "ui", title: "A player sees the page", steps: [{ client: "a", open: "/" }] });
    const found = await lobby(ui, () => async (input) => {
      asked.push(input);
      return { console: { ok: false, detail: "TypeError: join is not a function" }, results: [{ id: "ui", ok: true, detail: "1 steps in the browser." }] };
    });
    expect(asked).toEqual([{ console: true, consolePath: "/", criteria: [{ id: "ui", steps: [{ client: "a", kind: "open", path: "/" }] }] }]);
    expect(found.checks.find((c) => c.id === "app-console")).toMatchObject({ status: "failed", detail: "TypeError: join is not a function" });
    expect(found.checks.find((c) => c.id === "ui")).toMatchObject({ status: "passed" });
    expect(found.state).toBe("failed");
    const none = await lobby(ui, () => async () => null);
    expect(none.checks.find((c) => c.id === "ui")).toMatchObject({ status: "waiting" });
    expect(none.checks.find((c) => c.id === "app-console")).toMatchObject({ status: "waiting", required: false });
    expect(none.state).toBe("waiting");
  });

  it("does not call a version verified when required checks were taken away since the one before", async () => {
    const port = await listen(createServer({ scoresFile: undefined }) as http.Server);
    const keep = { id: "home", title: "Home", steps: [{ client: "a", request: "GET /" }] };
    const dir = project(spec(keep, { id: "join", title: "Join", required: false, steps: [{ client: "a", request: "GET /" }] }));
    const r = await checkApp({ target: { kind: "container", host: "127.0.0.1", port }, dir, requiredBefore: ["home", "join", "score"] });
    expect(r.checks.find((c) => c.id === "app-criteria-kept")).toMatchObject({ status: "waiting", detail: "Since the version before, these required checks were removed or made optional: join, score. A person has to agree to that." });
    expect(r.state).toBe("waiting");
    const same = await checkApp({ target: { kind: "container", host: "127.0.0.1", port }, dir, requiredBefore: ["home"] });
    expect(same.checks.some((c) => c.id === "app-criteria-kept")).toBe(false);
    expect(same.state).toBe("passed");
  });

  it("does not take a project without criteria for verified", async () => {
    expect((await lobby()).state).toBe("basic");
  });

  it("fails a criteria file it cannot read instead of skipping it", async () => {
    const r = await lobby({ "orqestra.verify.json": '{ "criteria": [{ "id": "x" }] }' });
    expect(r.state).toBe("failed");
    expect(r.checks.at(-1)).toMatchObject({ id: "app-criteria", status: "failed" });
    expect(r.checks.at(-1)!.detail).toContain('"x"');
  });

  it("never follows a criterion to another address than the app's own", async () => {
    const r = await lobby(spec({ id: "out", title: "x", steps: [{ client: "a", request: "GET //example.com/" }] }));
    expect(r.checks.at(-1)).toMatchObject({ id: "app-criteria", status: "failed" });
  });

  it("says the server stopped during the checks", async () => {
    const port = await listen(createServer({ scoresFile: undefined }) as http.Server);
    const r = await checkApp({ target: { kind: "container", host: "127.0.0.1", port }, dir: project({}), alive: () => Promise.resolve(false) });
    expect(r.checks.at(-1)).toMatchObject({ id: "app-running", status: "failed" });
    expect(r.state).toBe("failed");
  });
});
