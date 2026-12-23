import http from "node:http";
import { afterAll, beforeAll, expect, it } from "vitest";
import { TARGETS, checkTarget, report, verdict } from "./check.mjs";

let server, base, calls = 0;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    calls++;
    if (req.url === "/healthz") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, environment: "dev" })); return; }
    if (req.url === "/wrong-env") { res.writeHead(200); res.end(JSON.stringify({ ok: true, environment: "commercial" })); return; }
    if (req.url === "/login") { res.writeHead(302, { location: "/signin" }); res.end(); return; }
    if (req.url === "/flaky" && calls % 2 === 1) { req.socket.destroy(); return; }
    if (req.url === "/flaky") { res.writeHead(200); res.end("Orqestra"); return; }
    if (req.url === "/slow") return; // never answers
    res.writeHead(500); res.end("down");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });
const fast = { pauseMs: 0, timeoutMs: 500 };

it("passes a healthy Live server and a sign-in redirect", async () => {
  expect(await checkTarget({ name: "live", url: `${base}/healthz`, expect: { status: [200], json: { ok: true, environment: "dev" } } }, fast)).toMatchObject({ ok: true, status: 200 });
  expect(await checkTarget({ name: "app", url: `${base}/login`, expect: { status: [200, 302] } }, fast)).toMatchObject({ ok: true, status: 302 });
});

it("fails a server that answers for the wrong environment, an error status and a server that never answers", async () => {
  expect((await checkTarget({ name: "x", url: `${base}/wrong-env`, expect: { status: [200], json: { environment: "dev" } } }, fast)).problem).toMatch(/environment is "commercial"/);
  expect((await checkTarget({ name: "x", url: `${base}/broken`, expect: { status: [200] } }, fast)).problem).toBe("HTTP 500");
  expect((await checkTarget({ name: "x", url: `${base}/slow`, expect: { status: [200] } }, fast)).problem).toMatch(/no answer/);
});

it("tries again once, so one dropped connection is not reported as an outage", async () => {
  calls = 0;
  expect(await checkTarget({ name: "x", url: `${base}/flaky`, expect: { status: [200], text: "Orqestra" } }, fast)).toMatchObject({ ok: true });
});

it("names every down service in the report, and checks only public https addresses", () => {
  const md = report([{ name: "A", ok: true, status: 200, ms: 5 }, { name: "B", ok: false, problem: "HTTP 502" }]);
  expect(md).toContain("1 down"); expect(md).toContain("| B | Down | HTTP 502 |");
  expect(verdict({ status: [200], text: "x" }, 200, "y")).toMatch(/does not contain/);
  for (const t of TARGETS) expect(t.url).toMatch(/^https:\/\//);
});

it("passes staging only while it sends visitors to the Cloudflare Access sign-in", () => {
  const staging = TARGETS.find((t) => t.name.startsWith("Staging")).expect;
  expect(verdict(staging, 302, "", "https://damp-sunset-0f8a.cloudflareaccess.com/cdn-cgi/access/login/staging.orqestra.se?kid=x")).toBe("");
  expect(verdict(staging, 200, "<html>")).toMatch(/may be open to everyone/);
  expect(verdict(staging, 302, "", "https://evil.example/")).toMatch(/instead of the sign-in page/);
});
