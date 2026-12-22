#!/usr/bin/env node
// Read-only: how many Supabase calls per hour and path, and how many realtime broadcasts per hour and event,
// so a loop like the one on 2026-12-15 (about 210 000 calls an hour) is seen in time.
//
//   SUPABASE_ACCESS_TOKEN=<personal access token> node tools/supabase-load/measure.mjs <project-ref> [hours=24]
//   node tools/supabase-load/measure.mjs --print-sql            (only prints the queries, needs no token)
//
// Project refs: 0rqestra wlwspolislzdkdqukdfd, orqestra-commercial pcvfhmoedimxzpvsybkh.
// Only SELECTs are sent (edge_logs through the Management API's log endpoint, realtime.messages through its
// read-only query endpoint). The token is read from the environment and never printed or written.
// The exact response shapes of the two endpoints may change: the script prints what it gets as plain rows.

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const printOnly = process.argv.includes("--print-sql");
const [ref, hoursArg] = args;
const hours = Math.max(1, Math.min(168, Number(hoursArg ?? 24) || 24));

const logSql = `select timestamp_trunc(timestamp, hour) as hour, regexp_extract(request.path, r'^(/[^/]+/v1/[^?]*)') as path, count(*) as calls
from edge_logs cross join unnest(metadata) as m cross join unnest(m.request) as request
group by hour, path order by hour desc, calls desc limit 200`;

// Broadcasts of the current day's partition(s): realtime.messages is partitioned per day.
const messagesSql = `select date_trunc('hour', inserted_at) as hour, event, count(*) as messages
from realtime.messages where inserted_at > now() - interval '${hours} hours'
group by 1, 2 order by 1 desc, 3 desc limit 200`;

if (printOnly) {
  console.log(`-- edge_logs (last ${hours} h)\n${logSql}\n\n-- realtime.messages\n${messagesSql}`);
  process.exit(0);
}
const token = process.env.SUPABASE_ACCESS_TOKEN;
if (!ref || !/^[a-z]{20}$/.test(ref) || !token) {
  console.error("Usage: SUPABASE_ACCESS_TOKEN=... node tools/supabase-load/measure.mjs <project-ref> [hours]   (or --print-sql)");
  process.exit(2);
}

const api = `https://api.supabase.com/v1/projects/${ref}`;
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

async function json(url, init) {
  const r = await fetch(url, { ...init, headers });
  if (!r.ok) throw new Error(`${r.status} from ${new URL(url).pathname}`);
  return r.json();
}
function table(rows, cols) {
  if (!rows?.length) return console.log("  (no rows)");
  for (const r of rows) console.log("  " + cols.map((c) => String(r[c] ?? "").padEnd(c === "hour" ? 26 : 12)).join(" "));
}

const end = new Date();
const start = new Date(end.getTime() - Math.min(hours, 24) * 3_600_000); // the log endpoint allows one day per call
console.log(`Calls per hour and path (last ${Math.min(hours, 24)} h)`);
const logs = await json(`${api}/analytics/endpoints/logs.all?${new URLSearchParams({ sql: logSql, iso_timestamp_start: start.toISOString(), iso_timestamp_end: end.toISOString() })}`);
const rows = logs.result ?? logs;
table(rows, ["hour", "calls", "path"]);
const perHour = new Map();
for (const r of rows) perHour.set(r.hour, (perHour.get(r.hour) ?? 0) + Number(r.calls));
const worst = Math.max(0, ...perHour.values());
console.log(`\nBusiest hour: ${worst} calls${worst > 20_000 ? "   <-- high; normal use is a few thousand" : ""}`);

console.log(`\nRealtime broadcasts per hour and event`);
const messages = await json(`${api}/database/query`, { method: "POST", body: JSON.stringify({ query: messagesSql, read_only: true }) });
table(messages, ["hour", "messages", "event"]);
