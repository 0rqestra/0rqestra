// Measures what a shared project costs while the two instances run (soak phase): how many entries the
// workspace log gains (each is one database write and one Realtime broadcast to every member online), by kind.
// Signs in as user A with its own session; prints counts only, never the account or a token.
//   node traffic-observer.mjs <E2E_DIR> <app folder> <minutes>
import fs from "node:fs";
import path from "node:path";

const [dir, app, minutes = "5"] = process.argv.slice(2);
const creds = JSON.parse(fs.readFileSync(path.join(dir, "creds", "a.json"), "utf8"));
const config = JSON.parse(fs.readFileSync(path.join(app, "teams-config.json"), "utf8"));
const { sharedProjectId } = JSON.parse(fs.readFileSync(path.join(dir, "state", "project.json"), "utf8"));
const base = config.supabaseUrl.replace(/\/$/, "");
const headers = { apikey: config.publishableKey, "Content-Type": "application/json" };

const grant = await fetch(`${base}/auth/v1/token?grant_type=password`, { method: "POST", headers, body: JSON.stringify({ email: creds.email, password: creds.password }) });
if (!grant.ok) { console.log(`observer: sign-in failed (${grant.status})`); process.exit(1); }
const { access_token: token } = await grant.json();
const changes = async (since) => {
  const r = await fetch(`${base}/rest/v1/rpc/workspace_changes`, { method: "POST", headers: { ...headers, Authorization: `Bearer ${token}` }, body: JSON.stringify({ p_project_id: sharedProjectId, p_since: since, p_limit: 1000 }) });
  if (!r.ok) throw new Error(`workspace_changes ${r.status}`);
  return r.json();
};

const start = await changes(null);
let since = start.head;
const startHead = start.head;
const kinds = {};
const perMinute = [];
const end = Date.now() + Number(minutes) * 60_000;
let minuteStart = since;
let minuteAt = Date.now();
while (Date.now() < end) {
  await new Promise((r) => setTimeout(r, 10_000));
  const c = await changes(since);
  for (const e of c.events) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
  since = c.resync ? c.head : Math.max(since, ...c.events.map((e) => e.seq));
  if (Date.now() - minuteAt >= 60_000) { perMinute.push(since - minuteStart); minuteStart = since; minuteAt = Date.now(); }
}
const total = since - startHead;
console.log(JSON.stringify({ minutes: Number(minutes), entries: total, perMinute, kinds, broadcastsEstimate: `${total} sent + ${total} x members online received` }));
