#!/usr/bin/env node
// Makes the cloud worker's JWT (role cloud_worker, worker_id, jti, exp), signed HS256 with the Supabase project's
// JWT secret, and writes it to a file only root can read. It never prints the token or the secret: it prints the
// SQL that registers the token (Supabase's SQL editor), so the token works only once it is registered, and stops
// working when it expires, when a new token is registered for the same worker, or when the worker is revoked.
//
//   node apps/cloud/deploy/worker-token.mjs --worker do-ams3-1 --secret-file ./jwt-secret.txt --out ./worker.jwt [--days 30]
//
// The secret file holds the project's (legacy) JWT secret and nothing else. Delete it afterwards.
import { createHmac, randomUUID } from "node:crypto";
import fs from "node:fs";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
function fail(message) {
  console.error(message);
  process.exit(1);
}

const worker = arg("worker");
const secretFile = arg("secret-file");
const out = arg("out");
const days = Number(arg("days", "30"));
if (!worker || !/^[A-Za-z0-9_.-]{1,64}$/.test(worker)) fail("--worker: letters, digits, . _ - (at most 64).");
if (!secretFile) fail("--secret-file: a file with the project's JWT secret (never pass the secret itself as an argument).");
if (!out) fail("--out: where to write the token (it is created with mode 600 and must not exist).");
if (!Number.isInteger(days) || days < 1 || days > 90) fail("--days: 1 to 90.");
if (fs.existsSync(out)) fail(`${out} exists: choose another file, or remove the old token first.`);

const secret = fs.readFileSync(secretFile, "utf8").trim();
if (secret.length < 32) fail("The secret file looks wrong (shorter than 32 characters).");

const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const exp = now + days * 86_400;
const jti = randomUUID();
// The claims the database checks (supabase/migrations/20261216100000_cloud_production.sql), as the end-to-end test
// signs them. No sub: the worker is not a person.
const payload = { role: "cloud_worker", worker_id: worker, jti, iat: now, exp };
const head = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}`;
const token = `${head}.${createHmac("sha256", secret).update(head).digest("base64url")}`;

fs.writeFileSync(out, `${token}\n`, { mode: 0o600, flag: "wx" });
const expires = new Date(exp * 1000).toISOString();
console.log(`Wrote the token for worker ${worker} to ${out} (mode 600). It expires ${expires}.`);
console.log("");
console.log("Register it in the Commercial project's SQL editor (the token does nothing until then):");
console.log("");
console.log(`  select public.admin_cloud_worker_register('${worker}', '${jti}', '${expires}');`);
console.log("");
console.log("Then put the token in /etc/orqestra/worker.env as ORQ_WORKER_JWT and restart the worker.");
console.log("Registering a new token for the same worker ends the old one at once.");
