// The runner that plays a project's browser criteria, run for real with a headless Chromium against small apps of this test's own.
// Skipped where there is no Chromium (the runner itself only ever runs in its container on Linux).
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHROME, runLocally } from "./browser-local.testing";
import type { BrowserInput, BrowserStep } from "./browser-runner";

// A lobby in one file: a page that creates or joins a lobby by code and shows who is in it, and one broken page.
const PAGE = `<!doctype html><meta charset="utf-8"><title>Lobby</title>
<input id="name"><button id="create">Create</button><input id="code-input"><button id="join">Join</button>
<p id="code"></p><ul id="players"></ul><p id="key">none</p><button id="hidden" style="display:none">x</button>
<script>
  let code = null;
  const say = async (body) => { const r = await (await fetch('/api', { method: 'POST', body: JSON.stringify(body) })).json(); code = r.code; document.getElementById('code').textContent = code; show(r.players); };
  const show = (players) => { document.getElementById('players').innerHTML = players.map((p) => '<li>' + p + '</li>').join(''); };
  document.getElementById('create').onclick = () => say({ name: document.getElementById('name').value });
  document.getElementById('join').onclick = () => say({ name: document.getElementById('name').value, code: document.getElementById('code-input').value });
  setInterval(async () => { if (code) show((await (await fetch('/api?code=' + code)).json()).players); }, 100);
  addEventListener('keydown', (e) => { document.getElementById('key').textContent = e.key; });
  localStorage.setItem('visits', String(Number(localStorage.getItem('visits') || 0) + 1));
  document.title = 'Lobby ' + localStorage.getItem('visits');
</script>`;
const BROKEN = `<!doctype html><button id="create">Create</button><script>missingFunction();</script><script src="/gone.js"></script>`;

const lobbies = new Map<string, string[]>();
let server: http.Server;
let origin = "";
let dir = "";

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orq-browser-"));
  server = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://app");
    if (url.pathname === "/api") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const asked = body ? (JSON.parse(body) as { name: string; code?: string }) : null;
        const code = asked?.code ?? url.searchParams.get("code") ?? `L${lobbies.size + 1}`;
        if (asked) lobbies.set(code, [...(lobbies.get(code) ?? []), asked.name]);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ code, players: lobbies.get(code) ?? [] }));
      });
      return;
    }
    const page = url.pathname === "/" ? PAGE : url.pathname === "/broken" ? BROKEN : null;
    res.writeHead(page ? 200 : 404, { "content-type": page ? "text/html" : "text/plain" }).end(page ?? "no");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => {
  server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const run = (input: Partial<BrowserInput>) => runLocally({ origin, root: null, console: false, budgetMs: 40_000, criteria: [], ...input });

const step = (client: string, kind: BrowserStep["kind"], more: Partial<BrowserStep> = {}): BrowserStep => ({ client, kind, ...more });

// Needs no browser: the runner gives up before it starts one.
it("says why a run gave no result, as the worker does", async () => {
  const closing = net.createServer((socket) => socket.destroy());
  await new Promise<void>((r) => closing.listen(0, "127.0.0.1", r));
  const nowhere = `http://127.0.0.1:${(closing.address() as { port: number }).port}`;
  await expect(run({ origin: nowhere })).rejects.toThrow("the browser cannot reach the app");
  closing.close();
}, 30_000);

describe.skipIf(!CHROME)("the browser runner", () => {
  it("plays two players through a lobby, each with their own page and storage, and a reconnect", async () => {
    const found = await run({
      console: true,
      criteria: [{
        id: "lobby",
        steps: [
          step("ann", "open", { path: "/" }),
          step("ann", "fill", { selector: "#name", text: "Ann" }),
          step("ann", "click", { selector: "#create" }),
          step("ann", "read", { selector: "#code", save: "code" }),
          step("ben", "open", { path: "/" }),
          step("ben", "fill", { selector: "#name", text: "Ben" }),
          step("ben", "fill", { selector: "#code-input", text: "${code}" }),
          step("ben", "click", { selector: "#join" }),
          step("ann", "see", { selector: "#players", contains: "Ben" }),
          step("ben", "see", { selector: "#players li", count: 2 }),
          step("ben", "press", { key: "ArrowRight" }),
          step("ben", "see", { selector: "#key", contains: "ArrowRight" }),
          step("ben", "close"),
          step("ben", "open", { path: "/" }),
          step("ben", "see", { selector: "#key", contains: "none" }),
        ],
      }],
    });
    expect(found).toMatchObject({ console: { ok: true }, results: [{ id: "lobby", ok: true }] });
  }, 70_000);

  it("says which step failed and what the page itself reported", async () => {
    const found = await run({
      console: true,
      criteria: [
        { id: "broken", steps: [step("ann", "open", { path: "/broken" }), step("ann", "click", { selector: "#create" }), step("ann", "see", { selector: "#code", timeoutMs: 500 })] },
        { id: "hidden", steps: [step("ann", "open", { path: "/" }), step("ann", "click", { selector: "#hidden", timeoutMs: 500 })] },
      ],
    });
    const [broken, hidden] = found!.results;
    expect(broken).toMatchObject({ id: "broken", ok: false });
    expect(broken!.detail).toContain("Step 3 (ann see #code)");
    expect(broken!.detail).toContain("missingFunction");
    expect(hidden!.detail).toContain("not visible");
    expect(found!.console).toMatchObject({ ok: true });
  }, 70_000);

  it("finds a script that fails when the page opens", async () => {
    const found = await run({ console: true, origin: `${origin}`, criteria: [], consolePath: "/broken" });
    expect(found!.console!.ok).toBe(false);
    expect(found!.console!.detail).toContain("missingFunction");
    expect(found!.console!.detail).toContain("gone.js: status 404");
  }, 70_000);

  it("serves a page of files by itself when there is no server", async () => {
    const site = fs.mkdtempSync(path.join(dir, "site-"));
    fs.writeFileSync(path.join(site, "index.html"), `<p id="hello">hi</p><script>document.getElementById('hello').textContent = 'hello from the file';</script>`);
    const found = await run({ origin: null, root: site, console: true, criteria: [{ id: "says", steps: [step("a", "open", { path: "/" }), step("a", "see", { selector: "#hello", contains: "from the file" })] }] });
    expect(found).toMatchObject({ console: { ok: true }, results: [{ id: "says", ok: true }] });
  }, 70_000);
});
