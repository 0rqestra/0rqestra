/* global window */
// Local Chromium regression, synthetic draft only. Install tools/e2e with npm ci, then:
// CHROME_PATH=/path/to/chrome node apps/web/tests/start-draft.browser.mjs
// No account, external server, deployment or AI call. The app/login screen is a fixture; draft code and website are real.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "../../../tools/e2e/node_modules/playwright-core/index.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const listen = s => new Promise(r => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const probe = http.createServer();
const port = await listen(probe);
await new Promise(r => probe.close(r));
const app = `http://127.0.0.1:${port}`;
const web = spawn(process.execPath, [path.join(root, "apps/web/server.mjs")], {
  env: { ...process.env, PORT: String(port), ORQESTRA_SUPABASE_URL: "http://127.0.0.1:1", ORQESTRA_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic" },
  stdio: ["ignore", "pipe", "pipe"],
});
let browser;
const other = http.createServer((req, res) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  if (req.url === "/") { res.writeHead(302, { location: `${app}/start/` }); res.end(); }
  else res.end("<!doctype html><title>Synthetic sign-in</title>");
});
try {
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("web server did not start")), 10_000);
    web.stdout.on("data", d => { if (String(d).includes("Orqestra web:")) { clearTimeout(t); resolve(); } });
    web.on("exit", c => { clearTimeout(t); reject(new Error(`web server exit ${c}`)); });
  });
  const outside = `http://127.0.0.1:${await listen(other)}`;
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const context = await browser.newContext();
  const page = await context.newPage();
  const sent = [];
  page.on("request", r => sent.push(JSON.stringify({ url: r.url(), method: r.method(), body: r.postData(), headers: r.headers() })));
  await page.route("**/*", async route => {
    const u = new URL(route.request().url());
    if (![app, outside].includes(u.origin)) return route.abort();
    if (u.origin === app && u.pathname === "/draft-fixture.mjs") {
      return route.fulfill({ contentType: "text/javascript", body: fs.readFileSync(path.join(root, "apps/desktop/src/ui/start-draft.mjs"), "utf8") });
    }
    if (u.origin === app && u.pathname.startsWith("/app/")) {
      return route.fulfill({ headers: { "content-type": "text/html", "cross-origin-opener-policy": "same-origin", "referrer-policy": "no-referrer" }, body: `<!doctype html><textarea id="composer"></textarea><script type="module">
import {adoptDraft,takeDraft} from '/draft-fixture.mjs';
adoptDraft(window,sessionStorage);
window.takeDraft=()=>takeDraft(sessionStorage);
window.fixtureReady=true;
</script>` });
    }
    if (u.origin === app && u.pathname.startsWith("/supabase/")) return route.fulfill({ contentType: "application/json", body: "[]" });
    return route.continue();
  });
  // Original failure: a draft written on the other origin is discarded under COOP.
  await page.goto(`${outside}/login`);
  await page.evaluate(() => { window.name = "synthetic-cross-origin-draft"; });
  await page.goto(`${app}/app/`);
  await page.waitForFunction(() => window.fixtureReady);
  assert.equal(await page.evaluate(() => window.name), "");
  assert.equal(await page.evaluate(() => window.takeDraft()), null);
  // Fixed topology redirects before typing. Real site code carries the draft within the app origin.
  await page.goto(outside);
  assert.equal(page.url(), `${app}/start/`);
  const draft = "Synthetic private draft: bygg en app 🧪\nKeep this second line.";
  await page.locator("textarea").fill(draft);
  await Promise.all([page.waitForURL(`${app}/app/`), page.locator("[data-start]").evaluate(f => f.requestSubmit())]);
  await page.waitForFunction(() => window.fixtureReady);
  assert.equal(await page.evaluate(() => window.name), "");
  // A synthetic external sign-in roundtrip: the already-adopted draft stays in this tab's app-origin sessionStorage.
  await page.goto(`${outside}/login`);
  assert.equal(await page.evaluate(() => window.name), "");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("orqestra.startDraft")), null);
  await page.goto(`${app}/app/after-login`);
  await page.waitForFunction(() => window.fixtureReady);
  assert.equal(await page.evaluate(() => window.takeDraft()), draft);
  assert.equal(await page.evaluate(() => window.takeDraft()), null);
  assert.equal(await page.locator("#composer").inputValue(), ""); // Adoption never sends or submits it.
  assert.equal((await context.cookies()).length, 0);
  assert.ok(sent.every(r => !r.includes("Synthetic private draft") && !r.includes("Keep this second line")));
  assert.ok(sent.every(r => !r.includes('"method":"POST"') || r.includes("/supabase/rest/v1/rpc/public_plans")));
  console.log("PASS: original COOP loss reproduced; same-origin handoff, external sign-in roundtrip, single consumption and no request/cookie leak verified.");
} finally {
  await browser?.close();
  web.kill();
  await new Promise(r => other.close(r));
}
