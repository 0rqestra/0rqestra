// The checks of a version that has started: the built-in ones (it answers, everything its page loads is there) and the project's own
// acceptance criteria in orqestra.verify.json, run against a real server over HTTP and WebSocket with clients that share nothing.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { checkApp } from "./app-checks";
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
const lobby = async (files: Record<string, string> = {}) => {
  const port = await listen(createServer({ scoresFile: undefined }) as http.Server);
  return checkApp({ target: { kind: "container", host: "127.0.0.1", port }, dir: project(files) });
};
// The criteria the example ships with, which an agent's project can follow.
const EXAMPLE = path.resolve(__dirname, "../../examples/lobby-game/orqestra.verify.json");
const multiplayer = { "orqestra.verify.json": fs.readFileSync(EXAMPLE, "utf8") };

describe("checking a version that has started", () => {
  it("plays the lobby game with two players and a third, as the example's criteria say", async () => {
    const r = await lobby(multiplayer);
    expect(r.checks.filter((c) => c.status !== "passed")).toEqual([]);
    expect(r.state).toBe("passed");
    expect(r.checks.map((c) => c.id)).toEqual(["app-home", "app-assets", "join-by-code", "play-in-sync", "reconnect", "lobbies-apart"]);
  }, 20_000);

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

  it("waits for a person or the app for what it cannot check itself, and says so", async () => {
    const r = await lobby(spec({ id: "looks", title: "It looks right", manual: true }, { id: "screen", title: "Two windows see each other", browser: true }));
    expect(r.state).toBe("waiting");
    expect(r.checks.slice(-2).map((c) => c.status)).toEqual(["waiting", "waiting"]);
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
