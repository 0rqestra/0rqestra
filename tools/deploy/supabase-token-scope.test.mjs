// .github/scripts/supabase-token-scope.sh lets a deploy through only when the token reaches Commercial, is refused for
// Dev and Tentify, lists no other project, and is the token Philip reviewed. A local stand-in answers as Supabase's
// Management API would for a given token.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, ".github/scripts/supabase-token-scope.sh");
const COM = "pcvfhmoedimxzpvsybkh", DEV = "wlwspolislzdkdqukdfd", TENTIFY = "stohbiwcnyrhnsvfrrhr";
const fp = (t) => crypto.createHash("sha256").update(t).digest("hex").slice(0, 16);

// What each test token may see: per project the answer to its functions, and the answer to the project list.
const TOKENS = {
  scoped: { [COM]: 200, [DEV]: 403, [TENTIFY]: 403, list: [403] },
  scopedList: { [COM]: 200, [DEV]: 404, [TENTIFY]: 404, list: [200, [{ ref: COM }]] },
  personal: { [COM]: 200, [DEV]: 200, [TENTIFY]: 200, list: [200, [{ ref: COM }, { ref: DEV }, { ref: TENTIFY }]] },
  devOnlyRefused: { [COM]: 200, [DEV]: 403, [TENTIFY]: 200, list: [403] },
  otherProject: { [COM]: 200, [DEV]: 403, [TENTIFY]: 403, list: [200, [{ ref: COM }, { ref: "aaaaaaaaaaaaaaaaaaaa" }]] },
  wrongProject: { [COM]: 403, [DEV]: 403, [TENTIFY]: 403, list: [403] },
  flaky: { [COM]: 200, [DEV]: 500, [TENTIFY]: 403, list: [403] },
};

let server, api;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    const t = TOKENS[(req.headers.authorization ?? "").replace("Bearer ", "")];
    const send = (code, body = {}) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (!t) return send(401);
    if (req.method !== "GET") return send(405);
    if (req.url === "/v1/projects") return send(t.list[0], t.list[1] ?? { message: "forbidden" });
    const m = req.url.match(/^\/v1\/projects\/([a-z]{20})\/functions$/);
    if (m) return send(t[m[1]] ?? 404, []);
    send(404);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => {
  server.close();
  if (shim) fs.rmSync(shim, { recursive: true, force: true });
});

// The script runs on Linux in the deploy, which has sha256sum. macOS before 15 has only shasum, so the test lends it one.
let shim = "";
if (process.platform === "darwin" && spawnSync("sh", ["-c", "command -v sha256sum"]).status !== 0) {
  shim = fs.mkdtempSync(path.join(os.tmpdir(), "orq-sha-"));
  fs.writeFileSync(path.join(shim, "sha256sum"), '#!/bin/sh\nexec shasum -a 256 "$@"\n', { mode: 0o755 });
}
const PATH = [shim, process.env.PATH].filter(Boolean).join(":");

const run = (token, reviewed = fp(token)) => new Promise((resolve) => {
  const p = spawn("bash", [SCRIPT], { env: { PATH, SUPABASE_API: api, SUPABASE_ACCESS_TOKEN: token, SUPABASE_TOKEN_REVIEWED: reviewed } });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (out += d));
  p.on("close", (code) => resolve({ code, out }));
});

describe.skipIf(process.platform === "win32")("the Supabase token's scope is proven before a deploy", () => {
  it("passes a reviewed token scoped to Commercial, with or without the project list", async () => {
    for (const t of ["scoped", "scopedList"]) {
      const r = await run(t);
      expect(r.out).toContain(`reviewed token (${fp(t)})`);
      expect(r.code).toBe(0);
    }
  });

  it("stops a token that reaches Dev or Tentify, even when it is marked as reviewed", async () => {
    expect((await run("personal")).out).toContain(`can read project ${DEV}`);
    const r = await run("devOnlyRefused");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`can read project ${TENTIFY}`);
  });

  it("stops a token that lists another project, one that cannot reach Commercial, and an unclear answer", async () => {
    expect((await run("otherProject")).out).toContain("1 project(s) besides Commercial");
    expect((await run("wrongProject")).out).toContain("cannot read Commercial");
    const r = await run("flaky");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`could not prove that the token is refused for ${DEV} (HTTP 500)`);
  });

  it("stops a correctly scoped token that has not been reviewed, and prints only its fingerprint", async () => {
    for (const reviewed of ["", fp("someOtherToken")]) {
      const r = await run("scoped", reviewed);
      expect(r.code).toBe(1);
      expect(r.out).toContain(`SUPABASE_TOKEN_REVIEWED=${fp("scoped")}`);
      expect(r.out).not.toMatch(/\bscoped\b(?! to)/);
    }
  });
});
