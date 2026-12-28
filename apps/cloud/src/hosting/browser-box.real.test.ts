// The browser checks end to end against REAL Docker: the example lobby game is deployed by the Hosting Controller, on its own
// internal network, and checked by a real browser in its own container there. Then a version with a broken Join button.
//   ORQ_CLOUD_DOCKER=1 npx vitest run apps/cloud/src/hosting/browser-box.real.test.ts
// Needs a running Docker, node:22-bookworm and the browser image. ORQ_CLOUD_RUNTIME=runsc runs everything on gVisor, as on the server.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dockerCli } from "../docker";
import { BROWSER_IMAGE, browserBox } from "./browser-box";
import { HostingController } from "./controller";
import { detectHosting } from "./detect";
import { hostUser } from "./host-box";

const sh = (...args: string[]) => spawnSync("docker", args, { encoding: "utf8" });
const enabled = process.platform === "linux" && process.env.ORQ_CLOUD_DOCKER === "1" && sh("image", "inspect", BROWSER_IMAGE).status === 0;
const runtime = process.env.ORQ_CLOUD_RUNTIME || undefined;
const WORKER = `browser-test-${process.pid}`;
const EXAMPLE = path.resolve(__dirname, "../../examples/lobby-game");
const planOf = (dir: string) => {
  const pkg = fs.existsSync(path.join(dir, "package.json")) ? (JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as unknown) : null;
  return detectHosting({ packageJson: pkg, files: fs.readdirSync(dir) });
};

describe.skipIf(!enabled)("the browser checks against real Docker", () => {
  let tmp = "";
  let controller: HostingController;

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-realbrowser-"));
    fs.chmodSync(tmp, 0o755);
    const docker = dockerCli();
    fs.mkdirSync(path.join(tmp, "checks"));
    const browser = browserBox({ docker, root: path.join(tmp, "checks"), user: hostUser(), worker: WORKER, ...(runtime ? { runtime } : {}), log: (l) => console.log(l) });
    controller = new HostingController({ docker, root: path.join(tmp, "hosting"), worker: WORKER, healthAttempts: 40, healthEveryMs: 500, browser: browser.forApp, ...(runtime ? { runtime } : {}) });
  }, 60_000);
  afterAll(() => {
    const ids = sh("ps", "-aq", "--filter", `label=dev.orqestra.worker=${WORKER}`).stdout.split("\n").filter(Boolean);
    if (ids.length) sh("rm", "-f", ...ids);
    for (const n of sh("network", "ls", "-q", "--filter", `label=dev.orqestra.worker=${WORKER}`).stdout.split("\n").filter(Boolean)) sh("network", "rm", n);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const summary = (s: Awaited<ReturnType<HostingController["deploy"]>>) => s.verification?.checks.map((c) => `${c.status} ${c.id}${c.status === "passed" ? "" : `: ${c.detail}`}`);

  it("verifies the example lobby game, then keeps it when the next version's Join button does not work", async () => {
    const first = await controller.deploy("shownlobby_1", EXAMPLE, planOf(EXAMPLE));
    expect(summary(first)).toEqual(["passed app-home", "passed app-assets", "passed app-console", "passed join-by-code", "passed play-in-sync", "passed reconnect", "passed lobbies-apart", "passed in-the-browser", "passed app-running"]);
    expect(first.verification?.state).toBe("passed");

    const broken = path.join(tmp, "broken");
    fs.cpSync(EXAMPLE, broken, { recursive: true });
    const page = path.join(broken, "public/app.js");
    fs.writeFileSync(page, fs.readFileSync(page, "utf8").replace('act("enter", { lobby: l.id })', 'act("join", { lobby: l.id })'));
    const second = await controller.deploy("shownlobby_1", broken, planOf(broken));
    expect(second).toMatchObject({ state: "running", current: { version: 1 }, verification: { attempt: 2, state: "failed" }, failure: { kind: "checks" } });
    expect(summary(second)!.filter((l) => !l.startsWith("passed"))).toEqual(["failed in-the-browser: Step 10 (nora see #players li): expected 2 of them, there are 1"]);
  }, 300_000);

  it("verifies an ordinary web app with a backend, and keeps it when the API loses what was saved", async () => {
    const page = '<!doctype html><meta charset="utf-8"><title>Notes</title><form id="f"><input id="text"><button id="add">Add</button></form><ul id="list"></ul>'
      + '<script type="module">const show = async () => { const { notes } = await (await fetch("/api/notes")).json(); document.querySelector("#list").replaceChildren(...notes.map((n) => Object.assign(document.createElement("li"), { textContent: n }))); };'
      + 'document.querySelector("#f").addEventListener("submit", async (e) => { e.preventDefault(); await fetch("/api/notes", { method: "POST", body: JSON.stringify({ text: document.querySelector("#text").value }) }); await show(); }); await show();</script>';
    const server = `import http from "node:http";
const notes = [];
const send = (res, status, type, body) => { res.writeHead(status, { "content-type": type }); res.end(body); };
http.createServer((req, res) => {
  if (req.url === "/api/notes" && req.method === "GET") return send(res, 200, "application/json", JSON.stringify({ notes }));
  if (req.url === "/api/notes" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => { body += c; });
    return req.on("end", () => { const { text } = JSON.parse(body || "{}"); if (!text) return send(res, 400, "text/plain", "empty"); notes.push(text); send(res, 201, "text/plain", "saved"); });
  }
  send(res, req.url === "/" ? 200 : 404, "text/html; charset=utf-8", req.url === "/" ? ${JSON.stringify(page)} : "no");
}).listen(process.env.PORT);
`;
    const criteria = [
      { id: "api", title: "A saved note is listed, and an empty one is refused", steps: [
        { client: "ann", request: "POST /api/notes", body: { text: "milk" }, status: 201 },
        { client: "ann", request: "POST /api/notes", body: { text: "" }, status: 400 },
        { client: "ben", request: "GET /api/notes", expect: { notes: { contains: "milk" } } }] },
      { id: "page", title: "A note typed on the page shows in the list", steps: [
        { client: "ann", open: "/" }, { client: "ann", fill: "#text", text: "bread" }, { client: "ann", click: "#add" }, { client: "ann", see: "#list", contains: "bread" }] },
    ];
    const write = (dir: string, code: string) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "notes", type: "module", scripts: { start: "node server.js" } }));
      fs.writeFileSync(path.join(dir, "server.js"), code);
      fs.writeFileSync(path.join(dir, "orqestra.verify.json"), JSON.stringify({ criteria }));
      return dir;
    };
    const good = write(path.join(tmp, "notes"), server);
    const first = await controller.deploy("notes_1", good, planOf(good));
    expect(summary(first)).toEqual(["passed app-home", "passed app-assets", "passed app-console", "passed api", "passed page", "passed app-running"]);
    expect(first.verification?.state).toBe("passed");

    const broken = write(path.join(tmp, "notes-broken"), server.replace("JSON.stringify({ notes })", "JSON.stringify({ notes: [] })"));
    const second = await controller.deploy("notes_1", broken, planOf(broken));
    expect(second).toMatchObject({ state: "running", current: { version: 1 }, verification: { attempt: 2, state: "failed" }, failure: { kind: "checks" } });
    expect(summary(second)!.filter((l) => !l.startsWith("passed")).map((l) => l.split(":")[0])).toEqual(["failed api", "failed page"]);
  }, 300_000);

  it("finds a script that fails on a page of files", async () => {
    const site = path.join(tmp, "site");
    fs.mkdirSync(site, { recursive: true });
    fs.writeFileSync(path.join(site, "index.html"), '<h1>Game</h1><script src="game.js"></script>');
    fs.writeFileSync(path.join(site, "game.js"), "startGame();");
    const s = await controller.deploy("site_1", site, planOf(site));
    const found = s.verification!.checks.find((c) => c.id === "app-console")!;
    expect(found).toMatchObject({ status: "failed" });
    expect(found.detail).toContain("startGame is not defined");
  }, 200_000);
});
