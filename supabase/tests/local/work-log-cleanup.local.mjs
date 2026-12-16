// The proposal supabase/proposed/20261218100000_work_log_cleanup.sql on top of every migration (Commercial order):
// rows that may go (workspace.version, running task.progress) are cleaned after 7 days; file rows and critical rows
// (finished tasks, reviews, agent status) stay for 30 days. Local only:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55432 node supabase/tests/local/work-log-cleanup.local.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECTS, USERS, createDatabase, rpcAs } from "./pg-harness.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
process.env.PG_MIGRATION_ORDER = "commercial";
const db = await createDatabase("orq_work_log_cleanup");
await db.psql(fs.readFileSync(path.join(root, "supabase/proposed/20261218100000_work_log_cleanup.sql"), "utf8"));
const P = PROJECTS.p1;
const a = rpcAs(db.psql, USERS.a);
await a("set_project_workspace", { p_project_id: P, p_kind: "managed", p_quota_bytes: 4 * 1024 * 1024 });
let failed = 0;
const check = (name, ok, got = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` (${got})`}`); if (!ok) failed += 1; };

const add = (kind, info) => a("append_work_event", { p_project_id: P, p_op_id: crypto.randomUUID(), p_kind: kind, p_info: info });
await add("workspace.version", { version: 1, files: 1 });
await add("task.progress", { runId: "r", taskId: "t1", status: "working", done: 0, total: 1, title: "T" });
await add("task.progress", { runId: "r", taskId: "t1", status: "done", done: 1, total: 1, title: "T" });
await add("review.status", { runId: "r", taskId: "t1", status: "approved", title: "T" }).catch(() => add("agent.activity", { action: "task_started", runId: "r", taskId: "t1", title: "T" }));
await add("agent.activity", { action: "task_started", runId: "r", taskId: "t2", title: "T" });
// Age them: 10 days old.
await db.psql(`update public.workspace_events set created_at = now() - interval '10 days' where project_id = '${P}'`);
const old = await db.psql(`select string_agg(kind || coalesce(':' || (info->>'status'), ''), ',' order by seq) from public.workspace_events where project_id = '${P}'`);
// Push the head to the next cleanup (every 100th seq) with fresh rows that are spread over the minute limits.
const head = Number(await db.psql(`select seq from public.workspace_heads where project_id = '${P}'`));
await db.psql(`update public.workspace_heads set seq = ${Math.ceil((head + 101) / 100) * 100 - 1} where project_id = '${P}'`);
await add("agent.activity", { action: "task_started", runId: "r", taskId: "t3", title: "T" });
const left = await db.psql(`select string_agg(kind || coalesce(':' || (info->>'status'), ''), ',' order by seq) from public.workspace_events where project_id = '${P}' and created_at < now() - interval '1 day'`);
check("rows were there before the cleanup", old.includes("workspace.version") && old.includes("task.progress:working"), old);
check("workspace.version older than 7 days is cleaned", !left.includes("workspace.version"), left);
check("running progress older than 7 days is cleaned", !left.includes("task.progress:working"), left);
check("a finished task is kept", left.includes("task.progress:done"), left);
check("agent status is kept", left.includes("agent.activity"), left);
// The guard is still the guard.
const def = await db.psql("select pg_get_functiondef('public.append_work_event(uuid,uuid,text,jsonb)'::regprocedure)");
check("append_work_event still has the critical limit", def.includes("work:critical") && def.includes("rate_limited"));
await db.drop();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
