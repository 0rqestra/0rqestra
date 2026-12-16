#!/usr/bin/env node
// Sets up and runs the traffic guard's live test (apps/desktop/src/main/teams/traffic-guard.live.test.ts) against
// Orqestra Commercial with the two test accounts, on your own computer. Never prints a password or a token.
//
//   node tools/traffic-guard/live-creds.mjs              asks for the two accounts (passwords hidden), checks that
//                                                         they sign in, stores them in ~/.orqestra-live (only you can
//                                                         read it) and lists the projects both share
//   node tools/traffic-guard/live-creds.mjs --run <id>   runs the live test in that shared test project
//   node tools/traffic-guard/live-creds.mjs --forget     deletes the stored files
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const backend = JSON.parse(fs.readFileSync(path.join(root, "tools/releasing/commercial-backend.json"), "utf8"));
const url = backend.supabaseUrl.replace(/\/$/, "");
const key = backend.publishableKey;
const dir = path.join(os.homedir(), ".orqestra-live");
const file = (who) => path.join(dir, `commercial-${who}.json`);
const args = process.argv.slice(2);

function ask(question, hidden = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // Echo nothing while the password is typed.
      rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    }
    rl.question(question, (v) => { rl.close(); if (hidden) process.stdout.write("\n"); resolve(v.trim()); });
  });
}
async function signIn(email, password) {
  const r = await fetch(`${url}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: key, "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  if (!r.ok) return null;
  const v = await r.json();
  return { token: v.access_token, id: v.user.id };
}
async function projects(token) {
  const r = await fetch(`${url}/rest/v1/shared_projects?select=id,name&order=created_at.desc`, { headers: { apikey: key, authorization: `Bearer ${token}` } });
  return r.ok ? r.json() : [];
}

if (args[0] === "--forget") {
  for (const w of ["a", "b"]) fs.rmSync(file(w), { force: true });
  console.log("Deleted.");
  process.exit(0);
}

if (args[0] === "--run") {
  const project = args[1] ?? "";
  if (!/^[0-9a-f-]{36}$/.test(project)) { console.error("Usage: --run <shared project id> (run without arguments first to list them)"); process.exit(2); }
  for (const w of ["a", "b"]) if (!fs.existsSync(file(w))) { console.error("Run without arguments first to store the two accounts."); process.exit(2); }
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  const r = spawnSync(npx, ["vitest", "run", "apps/desktop/src/main/teams/traffic-guard.live.test.ts"], {
    cwd: root, stdio: "inherit", shell: process.platform === "win32",
    env: { ...process.env, ORQ_LIVE_A: file("a"), ORQ_LIVE_B: file("b"), ORQ_LIVE_PROJECT: project },
  });
  console.log("\nExpected: 5 passed, 0 skipped. Anything skipped or failed means the guard is not verified.");
  process.exit(r.status ?? 1);
}

console.log(`Orqestra Commercial (${new URL(url).host}). The two test accounts, never a real customer's.`);
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const ids = {};
for (const w of ["a", "b"]) {
  const email = await ask(`Email of test account ${w.toUpperCase()}: `);
  const password = await ask(`Password of test account ${w.toUpperCase()} (hidden): `, true);
  const s = await signIn(email, password);
  if (!s) { console.error(`Account ${w.toUpperCase()} could not sign in. Nothing was stored for it.`); process.exit(1); }
  fs.writeFileSync(file(w), JSON.stringify({ url, publishableKey: key, email, password }), { mode: 0o600 });
  ids[w] = s;
  console.log(`  ${w.toUpperCase()} signs in. Stored in ${file(w)} (only you can read it).`);
}
if (ids.a.id === ids.b.id) { console.error("A and B are the same account."); process.exit(1); }
const pa = await projects(ids.a.token);
const pb = new Set((await projects(ids.b.token)).map((p) => p.id));
const both = pa.filter((p) => pb.has(p.id));
console.log(both.length ? "\nShared projects both accounts are in:" : "\nNo shared project has both accounts. The two-user workflow makes one (docs/e2e-commercial.md).");
for (const p of both) console.log(`  ${p.id}  ${p.name}`);
if (both.length) console.log(`\nThen: node tools/traffic-guard/live-creds.mjs --run ${both[0].id}`);
