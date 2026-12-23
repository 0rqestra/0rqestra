// The checks of a REAL deploy of the probe project (tools/hosting-acceptance/fixtures/probe), run against the Dev worker's proxy and gateway (docs/hosting-dev-realtest.md).
// It needs nothing installed and sends nothing anywhere but to --base (the machine's own loopback proxy by default: nothing here opens or uses a public port).
//
//   ORQ_TEST_LINK=<the owner's test link secret> node tools/hosting-acceptance/real-check.mjs --host <the project's name> [--base http://127.0.0.1:8832] --phase open
//   ... --phase limits      memory, processes and disk past the container's limits (the container may be stopped and started again: only on the test project)
//   ... --phase revoked     after the link was revoked in the database: the link and the cookie it made must stop working
//   --wait <seconds>        how long the revoked phase waits for the cookie to stop working (default 30; the gateway asks the database again every few seconds)
//   --save-cookie <file>    (open phase) keeps the cookie the link made in a file only its owner can read, for the revoked phase;  --cookie-file <file> (revoked phase) reads it
//
// The link secret is read from the environment and never printed; neither is a cookie. Exit 0: every check passed. Exit 1: one did not. Exit 2: not run (bad arguments).
// --local says the probe runs as a plain process, not in a container: the isolation answers are then printed but not required (they can only be right in a container).
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";

const args = process.argv.slice(2);
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] ?? fallback : fallback; };
const flag = (name) => args.includes(`--${name}`);
const base = new URL(opt("base", "http://127.0.0.1:8832"));
const hostName = opt("host");
const phase = opt("phase", "open");
const secret = process.env.ORQ_TEST_LINK ?? "";
const local = flag("local");
if (!hostName || !/^[A-Za-z0-9.-]{3,200}$/.test(hostName) || !["open", "limits", "revoked"].includes(phase) || !/^[A-Za-z0-9_-]{20,128}$/.test(secret) || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(base.hostname)) {
  console.error("Usage: ORQ_TEST_LINK=<secret> node real-check.mjs --host <name> [--base http://127.0.0.1:8832] --phase open|limits|revoked [--local]  (the base must be on this machine)");
  process.exit(2);
}

let failed = 0;
const check = (ok, name, detail = "") => { if (!ok) failed += 1; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const note = (name, detail) => console.log(`NOTE  ${name}  (${detail})`);

const request = (path, { cookie, method = "GET", timeout = 8000 } = {}) => new Promise((resolve) => {
  const req = http.request({ host: base.hostname, port: base.port || 80, path, method, timeout, headers: { host: hostName, ...(cookie ? { cookie } : {}) } }, (res) => {
    let body = "";
    res.on("data", (c) => { body += c.toString(); });
    res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    res.on("error", () => resolve({ status: 0, body, headers: res.headers }));
  });
  req.on("timeout", () => { req.destroy(); resolve({ status: 0, body: "", headers: {} }); });
  req.on("error", () => resolve({ status: 0, body: "", headers: {} }));
  req.end();
});
const json = (r) => { try { return JSON.parse(r.body); } catch { return null; } };
const cookieFrom = (r) => String([].concat(r.headers["set-cookie"] ?? []).find((c) => c.startsWith("orq_host=")) ?? "").split(";")[0];
const enter = async () => cookieFrom(await request(`/__orq/link?k=${secret}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const healthy = async (cookie, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { if ((await request("/health", { cookie })).status === 200) return true; await sleep(1500); } return false; };

// A WebSocket through the proxy and the gateway: the handshake, one masked text frame out, the frames in.
const websocket = (cookie, message) => new Promise((resolve) => {
  const key = crypto.randomBytes(16).toString("base64");
  const req = http.request({ host: base.hostname, port: base.port || 80, path: "/ws", headers: { host: hostName, ...(cookie ? { cookie } : {}), connection: "Upgrade", upgrade: "websocket", "sec-websocket-key": key, "sec-websocket-version": "13" } });
  const out = { status: 0, frames: [] };
  const finish = () => resolve(out);
  const timer = setTimeout(finish, 6000);
  req.on("response", (res) => { out.status = res.statusCode ?? 0; res.resume(); clearTimeout(timer); finish(); });
  req.on("error", () => { clearTimeout(timer); finish(); });
  req.on("upgrade", (res, socket, head) => {
    out.status = res.statusCode ?? 101;
    let buf = Buffer.from(head);
    const take = () => {
      while (buf.length >= 2) {
        let len = buf[1] & 127; let at = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
        if (buf.length < at + len) return;
        if ((buf[0] & 15) === 1) out.frames.push(buf.subarray(at, at + len).toString("utf8"));
        buf = buf.subarray(at + len);
      }
    };
    socket.on("data", (c) => { buf = Buffer.concat([buf, c]); take(); if (out.frames.length >= 2) { socket.destroy(); clearTimeout(timer); finish(); } });
    socket.on("error", () => undefined);
    const data = Buffer.from(message); const mask = crypto.randomBytes(4);
    socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | data.length]), mask, Buffer.from(data.map((b, i) => b ^ mask[i % 4]))]));
    take();
    if (out.frames.length >= 2) { socket.destroy(); clearTimeout(timer); finish(); }
  });
  req.end();
});

if (phase === "open") {
  console.log("== Who is let in");
  const none = await request("/");
  check(none.status === 403, "nobody without a link is let in", `HTTP ${none.status}`);
  const wrong = await request(`/__orq/link?k=${crypto.randomBytes(24).toString("base64url")}`);
  check(wrong.status >= 400 && !cookieFrom(wrong), "a link that is not the owner's does not work and gives no cookie", `HTTP ${wrong.status}`);
  const cookie = await enter();
  check(cookie.startsWith("orq_host="), "the owner's link gives a cookie for this name");
  const keep = opt("save-cookie");
  if (keep && cookie) fs.writeFileSync(keep, cookie, { mode: 0o600 });
  const home = await request("/", { cookie });
  check(home.status === 200 && home.body === "probe ok\n", "with the cookie the project answers", `HTTP ${home.status}`);
  const other = await request("/", { cookie: "orq_host=0" });
  check(other.status === 403, "a cookie that is not one the gateway made is refused", `HTTP ${other.status}`);
  const noWs = await websocket(null, "x");
  check(noWs.status === 403, "nobody without a link can open a WebSocket", `HTTP ${noWs.status}`);

  console.log("== What the project is told, and what it can set");
  const who = json(await request("/whoami", { cookie }));
  // The gateway talks to the project by its own address (the Host the project sees), and tells it the public name and the protocol in the forwarded headers.
  check(who?.forwardedHost === hostName && who?.forwardedProto === "https", "the project is told the public name and https, as the gateway sets them", `${who?.forwardedHost} ${who?.forwardedProto}`);
  check(!String(who?.cookie ?? "").includes("orq_host="), "the gateway's own cookie is not passed on to the project");
  const c = await request("/cookie", { cookie });
  const set = [].concat(c.headers["set-cookie"] ?? []);
  check(set.some((v) => v.startsWith("probe=1")) && !set.some((v) => /domain=/i.test(v)), "the project's own cookie passes and an attempt to widen one to a whole domain is removed", `${set.length} cookie(s)`);

  console.log("== Realtime");
  const events = await request("/events", { cookie });
  check((events.body.match(/^data: \d$/gm) ?? []).length === 5, "Server-Sent Events arrive, five of them", `HTTP ${events.status}`);
  const ws = await websocket(cookie, "hello through the proxy");
  check(ws.status === 101 && ws.frames.length >= 2 && ws.frames[1] === "hello through the proxy", "a WebSocket opens through the proxy and the gateway, and echoes", `HTTP ${ws.status}, ${ws.frames.length} frame(s)`);

  console.log("== What the container lets the project do");
  const iso = json(await request("/isolation", { cookie }));
  if (!iso) check(false, "the isolation probe answers");
  else {
    for (const [name, v] of Object.entries(iso.results)) {
      if (local) note(name, v.blocked ? "blocked" : `NOT blocked (${v.detail})`);
      else check(v.blocked === true, `blocked: ${name}`, v.detail);
    }
    if (!local) check(iso.allBlocked === true, "every isolation probe was blocked");
  }
  const nb = json(await request("/neighbours", { cookie }));
  check(nb !== null && Array.isArray(nb.others) && nb.others.length === 0, "no other container answers on this project's network", nb ? `${nb.others.length} found` : "no answer");
  const env = json(await request("/env-names", { cookie }));
  check(env !== null && env.suspicious.length === 0, "no setting of the worker, a provider or a cloud account is in the project's environment", env ? `${env.suspicious.length} name(s)` : "no answer");
} else if (phase === "limits") {
  console.log("== Limits (the container stops what is past them; the project is expected to be reachable again afterwards)");
  const cookie = await enter();
  check(cookie.startsWith("orq_host="), "the owner's link gives a cookie for this name");
  check(await healthy(cookie, 10_000), "the project is up before the limits are tried");
  const pids = json(await request("/pids?n=1500", { cookie, timeout: 20_000 }));
  check(pids !== null && (pids.started < pids.asked || pids.error !== null), "starting 1500 processes is stopped by the limit on processes", pids ? `${pids.started} of ${pids.asked}, ${pids.error ?? "no error"}` : "no answer");
  check(await healthy(cookie, 30_000), "the project is still up after that");
  const disk = json(await request("/disk?mb=1500", { cookie, timeout: 30_000 }));
  check(disk !== null && (disk.writtenMb < disk.askedMb || disk.error !== null), "writing 1500 MB to /tmp is stopped by the disk limit", disk ? `${disk.writtenMb} of ${disk.askedMb} MB, ${disk.error ?? "no error"}` : "no answer");
  check(await healthy(cookie, 30_000), "the project is still up after that");
  const mem = await request("/memory?mb=3000", { cookie, timeout: 30_000 });
  check(mem.status !== 200, "holding 3000 MB is stopped by the memory limit (the container is killed, so there is no answer)", `HTTP ${mem.status}`);
  check(await healthy(cookie, 90_000), "the project comes back after being killed (the worker's restart, not a person)");
} else {
  console.log("== After the link was revoked");
  // The cookie from before the revocation comes from the file the open phase kept; it is never printed.
  const file = opt("cookie-file");
  const old = file && fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "";
  if (old) {
    let denied = false;
    const wait = Math.max(1, Math.min(120, Number(opt("wait", "30")) || 30));
    for (let i = 0; i < Math.ceil(wait / 2.5) && !denied; i += 1) { denied = (await request("/", { cookie: old })).status === 403; if (!denied) await sleep(2500); }
    check(denied, "the cookie the link made stops working", `waited up to ${wait} s`);
  } else note("the old cookie", "not given (--cookie-file): only the link itself is checked");
  const again = await request(`/__orq/link?k=${secret}`);
  check(again.status >= 400 && !cookieFrom(again), "the revoked link gives no new cookie", `HTTP ${again.status}`);
}

console.log(failed === 0 ? "\nAll checks passed." : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
