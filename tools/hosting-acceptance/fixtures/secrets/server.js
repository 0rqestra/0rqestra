/* eslint-disable @typescript-eslint/no-require-imports -- a plain script, run by node as it is, with no build and nothing to install */
// A project that has a secret and tells (without showing it) what its box allows: used by the real-Docker tests and the acceptance runs.
//   GET /env     {has, sha, uid}    whether STRIPE_KEY is set, the first 12 hex of its SHA-256 (never the value), and the user id it runs as
//   GET /egress  {reached}          whether it can reach the internet (it must not)
//   GET /write   {wrote}            whether it can write to its own files (it must not)
//   GET /hog                        allocates memory until the box's limit kills it
// At start it PRINTS the secret on purpose, so that a test can see the worker take it out of the logs.
const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const key = process.env.STRIPE_KEY;
console.log(`started with key ${key}`);
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex").slice(0, 12);
http.createServer((req, res) => {
  const json = (o) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
  if (req.url === "/env") return json({ has: key !== undefined, sha: key ? sha(key) : null, uid: process.getuid() });
  if (req.url === "/write") { try { fs.writeFileSync("/app/x", "x"); return json({ wrote: true }); } catch { return json({ wrote: false }); } }
  if (req.url === "/egress") {
    const probe = http.get({ host: "1.1.1.1", port: 80, path: "/", timeout: 2000 }, () => json({ reached: true }));
    probe.on("timeout", () => { probe.destroy(); json({ reached: false }); });
    probe.on("error", () => json({ reached: false }));
    return;
  }
  if (req.url === "/hog") { const hold = []; for (;;) hold.push(Buffer.alloc(32 * 1024 * 1024, 1)); }
  res.end("ok");
}).listen(Number(process.env.PORT) || 3000, process.env.HOST || "0.0.0.0", () => console.log("listening"));
