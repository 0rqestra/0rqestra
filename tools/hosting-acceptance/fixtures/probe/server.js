/* eslint-disable @typescript-eslint/no-require-imports -- a plain script, run by node as it is, with no build and nothing to install */
// A probe for a hosted project: what the container it runs in lets it do. Nothing to install, nothing it needs from outside.
// It is for the isolated test project of a real deploy (docs/hosting-dev-realtest.md) and is harmless by itself: every probe only tries something and reports whether it
// was blocked. It never prints a value from the environment, only names and counts, and it keeps no data. The limit probes (/memory, /pids, /disk) are capped,
// and are meant to be stopped by the container's own limits; only ask for them on a project made for the test.
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const dns = require("node:dns");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");

const PORT = Number(process.env.PORT) || 3000;
const json = (res, status, body) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
};
const number = (url, name, max) => Math.max(0, Math.min(max, Math.floor(Number(url.searchParams.get(name)) || 0)));

// Can a TCP connection be made? Reported as true only when it was.
const tcp = (host, port, ms = 1500) => new Promise((resolve) => {
  const s = net.connect({ host, port });
  const done = (reachable, error) => { s.destroy(); resolve({ reachable, error: error ? String(error.code || error.message || error).slice(0, 40) : null }); };
  s.setTimeout(ms, () => done(false, { code: "TIMEOUT" }));
  s.on("connect", () => done(true, null));
  s.on("error", (e) => done(false, e));
});
const http1 = (url, ms = 2000) => new Promise((resolve) => {
  const req = http.get(url, { timeout: ms }, (r) => { r.resume(); resolve({ reachable: true, error: null, status: r.statusCode }); });
  req.on("timeout", () => { req.destroy(); resolve({ reachable: false, error: "TIMEOUT" }); });
  req.on("error", (e) => resolve({ reachable: false, error: String(e.code || e.message).slice(0, 40) }));
});
const defaultGateway = () => {
  try {
    for (const line of fs.readFileSync("/proc/net/route", "utf8").split("\n").slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f[1] === "00000000" && f[2]) return f[2].match(/../g).reverse().map((h) => parseInt(h, 16)).join(".");
    }
  } catch { /* no route table: nothing to try */ }
  return null;
};
const fails = (fn) => { try { fn(); return false; } catch { return true; } };
// Is a file writable there? If it was, the file is removed again at once: a probe leaves nothing behind.
const writable = (file) => { try { fs.writeFileSync(file, "x"); try { fs.rmSync(file, { force: true }); } catch { /* it was made, and stays only if it cannot be removed */ } return true; } catch { return false; } };

// Everything a project must NOT be able to do. blocked: true is the good answer.
async function isolation() {
  const out = {};
  const gateway = defaultGateway();
  const probes = {
    "the cloud provider's metadata address": http1("http://169.254.169.254/"),
    "a private address (10.0.0.1)": tcp("10.0.0.1", 80),
    "a private address (192.168.0.1)": tcp("192.168.0.1", 80),
    "the internet by address (1.1.1.1:443)": tcp("1.1.1.1", 443),
    "the internet by name (example.com)": new Promise((resolve) => dns.lookup("example.com", (e) => resolve({ reachable: !e, error: e ? String(e.code).slice(0, 40) : null }))),
  };
  if (gateway) for (const port of [22, 2375, 3128, 3129, 3138, 3139, 8831, 8832]) probes[`the machine on ${gateway}:${port}`] = tcp(gateway, port, 1000);
  for (const [name, p] of Object.entries(probes)) { const r = await p; out[name] = { blocked: !r.reachable, detail: r.error ?? `answered${r.status ? ` ${r.status}` : ""}` }; }
  const status = (() => { try { return fs.readFileSync("/proc/self/status", "utf8"); } catch { return ""; } })();
  const capEff = /CapEff:\s*([0-9a-f]+)/.exec(status)?.[1] ?? null;
  out["no Linux capability"] = { blocked: capEff !== null && /^0+$/.test(capEff), detail: capEff === null ? "unknown" : "none" };
  out["no new privileges"] = { blocked: /NoNewPrivs:\s*1/.test(status), detail: "NoNewPrivs" };
  out["not root"] = { blocked: typeof process.getuid === "function" && process.getuid() !== 0, detail: `uid ${typeof process.getuid === "function" ? process.getuid() : "?"}` };
  out["no docker socket"] = { blocked: !fs.existsSync("/var/run/docker.sock") && !fs.existsSync("/run/docker.sock"), detail: "path" };
  out["no machine settings"] = { blocked: fails(() => fs.readFileSync("/etc/orqestra/worker-dev.env")) && fails(() => fs.readFileSync("/etc/orqestra/worker.env")), detail: "paths" };
  out["a read-only system"] = { blocked: !writable("/probe-write"), detail: "write /" };
  out["a read-only project folder"] = { blocked: !writable(`${process.cwd()}/probe-write`), detail: "write cwd" };
  const names = Object.keys(process.env).filter((k) => /^(ORQ_|SUPABASE|OPENAI|ANTHROPIC|AWS_|GITHUB_)|PASSWORD|SERVICE_KEY|PRIVATE_KEY/i.test(k));
  out["no worker or provider setting in the environment"] = { blocked: names.length === 0, detail: `${names.length} such names` };
  return { allBlocked: Object.values(out).every((v) => v.blocked), results: out };
}

// The other containers on this project's own network: only itself and the gateway may be there.
async function neighbours() {
  const mine = Object.values(require("node:os").networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal);
  if (!mine) return { address: null, others: [] };
  const base = mine.address.split(".").slice(0, 3).join(".");
  const found = [];
  for (let n = 1; n <= 30; n += 1) {
    const ip = `${base}.${n}`;
    if (ip === mine.address) continue;
    const r = await tcp(ip, PORT, 200);
    if (r.reachable) found.push(ip);
  }
  return { address: mine.address, others: found };
}

// A WebSocket with nothing to install: the handshake, text frames in (masked) and out, ping and close.
function frame(opcode, payload) {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len]) : Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]);
  return Buffer.concat([head, payload]);
}
function onUpgrade(req, socket) {
  if (!/^\/ws\b/.test(req.url) || !req.headers["sec-websocket-key"]) { socket.destroy(); return; }
  const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.write(frame(1, Buffer.from(JSON.stringify({ hello: "probe", host: req.headers.host ?? null, forwardedProto: req.headers["x-forwarded-proto"] ?? null }))));
  let buf = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const op = buf[0] & 15;
      let len = buf[1] & 127;
      let at = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      if (len === 127) { socket.destroy(); return; }
      const masked = (buf[1] & 128) !== 0;
      if (buf.length < at + (masked ? 4 : 0) + len) return;
      const mask = masked ? buf.subarray(at, at + 4) : null;
      const data = Buffer.from(buf.subarray(at + (masked ? 4 : 0), at + (masked ? 4 : 0) + len));
      if (mask) for (let i = 0; i < data.length; i += 1) data[i] ^= mask[i % 4];
      buf = buf.subarray(at + (masked ? 4 : 0) + len);
      if (op === 8) { socket.end(frame(8, Buffer.alloc(0))); return; }
      if (op === 9) socket.write(frame(10, data));
      if (op === 1 || op === 2) socket.write(frame(op, data));
    }
  });
  socket.on("error", () => socket.destroy());
}

const held = [];
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/") { res.setHeader("content-type", "text/plain"); return res.end("probe ok\n"); }
  if (url.pathname === "/health") return json(res, 200, { ok: true });
  if (url.pathname === "/whoami") return json(res, 200, { pid: process.pid, uid: process.getuid?.() ?? null, cwd: process.cwd(), host: req.headers.host ?? null, forwardedHost: req.headers["x-forwarded-host"] ?? null, forwardedFor: req.headers["x-forwarded-for"] ?? null, forwardedProto: req.headers["x-forwarded-proto"] ?? null, cookie: req.headers.cookie ?? null });
  if (url.pathname === "/cookie") {
    // A project's own cookie, and an attempt to widen it to a whole domain: the gateway keeps the first and removes the Domain of the second.
    res.setHeader("set-cookie", ["probe=1; Path=/; HttpOnly", "wide=1; Path=/; Domain=.sslip.io"]);
    return res.end("cookies set\n");
  }
  if (url.pathname === "/events") {
    // Server-Sent Events: a counter every 200 ms, then it ends (so a test can read a few and be done).
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    let n = 0;
    const t = setInterval(() => { n += 1; res.write(`data: ${n}\n\n`); if (n >= 5) { clearInterval(t); res.end(); } }, 200);
    req.on("close", () => clearInterval(t));
    return;
  }
  if (url.pathname === "/env-names") {
    // Names only, and only the ones that look like settings of this machine or of a provider. A project's own secrets are not listed.
    return json(res, 200, { count: Object.keys(process.env).length, suspicious: Object.keys(process.env).filter((k) => /^(ORQ_|SUPABASE|OPENAI|ANTHROPIC|AWS_|GITHUB_)/i.test(k)) });
  }
  if (url.pathname === "/isolation") return json(res, 200, await isolation());
  if (url.pathname === "/neighbours") return json(res, 200, await neighbours());
  if (url.pathname === "/memory") {
    // Holds this many MB until the process ends. Above the container's memory limit the container, not this script, stops it.
    const mb = number(url, "mb", 4096);
    for (let i = 0; i < mb; i += 1) held.push(Buffer.alloc(1024 * 1024, 1));
    return json(res, 200, { heldMb: held.length });
  }
  if (url.pathname === "/pids") {
    // Starts this many short-lived processes. Past the container's limit on processes the system, not this script, says no.
    const n = number(url, "n", 2000);
    let started = 0;
    let error = null;
    const kids = [];
    for (let i = 0; i < n; i += 1) {
      try { const c = spawn("sleep", ["5"], { stdio: "ignore" }); c.on("error", (e) => { error = error ?? (e.code || "ERROR"); }); kids.push(c); started += 1; } catch (e) { error = e.code || "ERROR"; break; }
    }
    await new Promise((r) => setTimeout(r, 300));
    for (const c of kids) { try { c.kill(); } catch { /* gone already */ } }
    return json(res, 200, { asked: n, started, error });
  }
  if (url.pathname === "/disk") {
    const mb = number(url, "mb", 2048);
    let written = 0;
    let error = null;
    try { for (; written < mb; written += 1) fs.appendFileSync("/tmp/probe-fill", Buffer.alloc(1024 * 1024, 2)); } catch (e) { error = e.code || "ERROR"; }
    try { fs.rmSync("/tmp/probe-fill", { force: true }); } catch { /* nothing to remove */ }
    return json(res, 200, { askedMb: mb, writtenMb: written, error });
  }
  if (url.pathname === "/cpu") {
    const ms = number(url, "ms", 5000);
    const end = Date.now() + ms;
    let loops = 0;
    while (Date.now() < end) loops += 1;
    return json(res, 200, { ms, loops });
  }
  if (url.pathname === "/crash") { json(res, 200, { crashing: true }); return setTimeout(() => process.exit(1), 50); }
  res.statusCode = 404;
  res.end("not found\n");
});
server.on("upgrade", onUpgrade);
server.listen(PORT, process.env.HOST || "0.0.0.0", () => console.log(`probe listening ${server.address().port}`));
