// Starts a detected product (detect.mjs) and returns where it answers: a static folder served by a tiny local server,
// or the product's own start command with PORT set, whose address is read from its output (a dev server prints
// "http://localhost:5173/") or found on the port it was given. Install and build run first when the product has them.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { builtStaticDir } from "./detect.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".svg": "image/svg+xml", ".webp": "image/webp", ".ico": "image/x-icon", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".wasm": "application/wasm", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".csv": "text/csv", ".txt": "text/plain", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf" };

export const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

export function killTree(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
  else { try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } } }
}

// A static server for one folder, never outside it.
export async function serveStatic(root) {
  const base = path.resolve(root);
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let file = path.resolve(base, `.${p}`);
    if (file !== base && !file.startsWith(base + path.sep)) { res.writeHead(403).end(); return; }
    try { if (fs.statSync(file).isDirectory()) file = path.join(file, "index.html"); } catch { /* not there */ }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { "content-type": "text/plain" }).end("not found"); return; }
      res.writeHead(200, { "content-type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream" }).end(data);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/`, stop: () => new Promise((r) => server.close(() => r())), log: () => "" };
}

// Runs one of the product's commands to its end (install, build), with a time limit. Returns { ok, ms, tail }.
export function runStep(command, cwd, timeoutMs, env = process.env) {
  const t0 = Date.now();
  const r = spawnSync(command, { cwd, shell: true, encoding: "utf8", timeout: timeoutMs, env, maxBuffer: 64 * 2 ** 20 });
  return { command, ok: r.status === 0, ms: Date.now() - t0, tail: String((r.stdout ?? "") + (r.stderr ?? "")).slice(-1500) };
}

const URL_IN = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{2,5})[^\s"')]*/;

// Starts a long-running command and waits until it answers over HTTP. Returns { url, stop, log } or throws with the
// command's output.
export async function serveCommand(command, cwd, { timeoutMs = 90_000, env = process.env } = {}) {
  const port = await freePort();
  const child = spawn(command, { cwd, shell: true, detached: process.platform !== "win32", env: { ...env, PORT: String(port), HOST: "127.0.0.1", BROWSER: "none", CI: "1" } });
  let log = "";
  let announced = null;
  const onData = (d) => { log = (log + d).slice(-20_000); const m = URL_IN.exec(String(d)); if (m && !announced) announced = `http://127.0.0.1:${m[1]}/`; };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  const stop = async () => { killTree(child); await sleep(300); };
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (child.exitCode !== null) { await stop(); throw new Error(`The start command ended (exit ${child.exitCode}) before it answered.\n${log.slice(-1500)}`); }
    for (const url of [announced, `http://127.0.0.1:${port}/`].filter(Boolean)) {
      try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); if (r.status < 500) return { url, stop, log: () => log }; } catch { /* not up yet */ }
    }
    await sleep(400);
  }
  await stop();
  throw new Error(`The start command did not answer within ${Math.round(timeoutMs / 1000)} s.\n${log.slice(-1500)}`);
}

// Install, build and start a detected product. Returns { ok, url, stop, steps, error }.
export async function startProduct(dir, detected, { installTimeoutMs = 10 * 60_000, buildTimeoutMs = 5 * 60_000, startTimeoutMs = 90_000, env = process.env } = {}) {
  const steps = [];
  const fail = (error) => ({ ok: false, url: null, stop: async () => {}, steps, error });
  if (detected.how === "none" || detected.how === "cli") return fail(detected.why ?? "Not a product that answers in a browser.");
  if (detected.install && !fs.existsSync(path.join(dir, "node_modules"))) {
    const s = runStep(detected.install, dir, installTimeoutMs, env); steps.push({ step: "install", ...s });
    if (!s.ok) return fail(`Install failed: ${s.command}`);
  }
  if (detected.build) {
    const s = runStep(detected.build, dir, buildTimeoutMs, env); steps.push({ step: "build", ...s });
    if (!s.ok) return fail(`Build failed: ${s.command}`);
  }
  try {
    if (detected.how === "static") {
      const root = builtStaticDir(detected);
      if (!root) return fail("The build wrote no folder with an index.html.");
      return { ok: true, steps, ...(await serveStatic(root)) };
    }
    return { ok: true, steps, ...(await serveCommand(detected.start, dir, { timeoutMs: startTimeoutMs, env })) };
  } catch (e) {
    return fail(String(e?.message ?? e));
  }
}
