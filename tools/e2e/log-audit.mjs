// After the two-user run: reads the shared project's whole workspace log (as user A) and checks that nothing was
// stored twice, that the traffic guard held, and that the idle period stayed quiet. Prints CHECK lines for
// report.mjs (phase "audit"); never an account, a token or file contents.
//   node log-audit.mjs <E2E_DIR> <app folder> [observer.json]
import fs from "node:fs";
import path from "node:path";

const [dir, app, observerFile] = process.argv.slice(2);
const check = (name, ok, value) => console.log(`[audit] CHECK ${ok ? "PASS" : "FAIL"} ${name} :: ${value}`);
const creds = JSON.parse(fs.readFileSync(path.join(dir, "creds", "a.json"), "utf8"));
const config = JSON.parse(fs.readFileSync(path.join(app, "teams-config.json"), "utf8"));
const { sharedProjectId } = JSON.parse(fs.readFileSync(path.join(dir, "state", "project.json"), "utf8"));
const base = config.supabaseUrl.replace(/\/$/, "");
const headers = { apikey: config.publishableKey, "Content-Type": "application/json" };

const grant = await fetch(`${base}/auth/v1/token?grant_type=password`, { method: "POST", headers, body: JSON.stringify({ email: creds.email, password: creds.password }) });
if (!grant.ok) { check("audit: the log could be read", false, `sign-in ${grant.status}`); process.exit(1); }
const { access_token: token } = await grant.json();
const events = [];
let since = 0;
let oldest = null;
for (;;) {
  const r = await fetch(`${base}/rest/v1/rpc/workspace_changes`, { method: "POST", headers: { ...headers, Authorization: `Bearer ${token}` }, body: JSON.stringify({ p_project_id: sharedProjectId, p_since: since, p_limit: 1000 }) });
  if (!r.ok) { check("audit: the log could be read", false, `workspace_changes ${r.status}`); process.exit(1); }
  const v = await r.json();
  if (v.resync) { oldest = v.oldest ?? null; since = Math.max(since, (v.oldest ?? 1) - 1); if (!v.events?.length) continue; }
  events.push(...(v.events ?? []));
  if (!v.events?.length || v.events.at(-1).seq >= v.head) break;
  since = v.events.at(-1).seq;
}
check("audit: the log could be read", events.length > 0, `${events.length} entries${oldest ? `, from ${oldest}` : ""}`);

const ops = new Map();
for (const e of events) ops.set(e.op_id, (ops.get(e.op_id) ?? 0) + 1);
const twice = [...ops.values()].filter((n) => n > 1).length;
check("audit: no entry is stored twice", twice === 0, `${twice} operation ids more than once`);

const seqs = events.map((e) => e.seq);
check("audit: the log is in order without repeats", seqs.every((s, i) => i === 0 || s > seqs[i - 1]), `${seqs.length} entries`);

// The guard: one workspace version per member and 15 seconds.
const lastVersion = new Map();
let tooClose = 0;
for (const e of events.filter((x) => x.kind === "workspace.version")) {
  const at = Date.parse(e.at);
  if (lastVersion.has(e.actor) && at - lastVersion.get(e.actor) < 14_500) tooClose += 1;
  lastVersion.set(e.actor, at);
}
check("audit: at most one workspace version per member and 15 seconds", tooClose === 0, `${tooClose} too close`);

// Finished tasks: one entry per task and status, per member, also across operation ids (an outbox that sent
// the same result again under a new id would show here; the same id twice is already refused by the database).
const finals = new Map();
for (const e of events.filter((x) => x.kind === "task.progress" && ["done", "failed", "blocked", "stopped", "unverified"].includes(x.info?.status))) {
  const key = `${e.actor}|${e.info?.runId}|${e.info?.taskId}|${e.info?.status}`;
  finals.set(key, (finals.get(key) ?? 0) + 1);
}
check("audit: every finished task is stored once", [...finals.values()].every((n) => n === 1), `${finals.size} finished`);

if (observerFile && fs.existsSync(observerFile)) {
  const o = JSON.parse(fs.readFileSync(observerFile, "utf8").trim().split("\n").filter((l) => l.startsWith("{")).at(-1) ?? "{}");
  const perMinute = o.perMinute ?? [];
  const worst = Math.max(0, ...perMinute);
  // Idle: a handful of entries at the start (A's soak file and the versions it gives), then nearly nothing.
  const ok = typeof o.entries === "number" && o.entries <= Math.max(12, 2 * (o.minutes ?? 5)) && worst <= 12;
  check("audit: the idle period stays quiet (log entries and broadcasts)", ok, `${o.entries} entries in ${o.minutes} min, worst minute ${worst}, ${JSON.stringify(o.kinds ?? {})}`);
} else {
  check("audit: the idle period stays quiet (log entries and broadcasts)", false, "no observer result");
}
