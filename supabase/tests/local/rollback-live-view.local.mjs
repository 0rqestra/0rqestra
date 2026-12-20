// Local only (needs PG_BIN and PG_PORT, see pg-harness.mjs): applies the two proposed migrations
// (supabase/proposed/20261216090000_* and supabase/migrations/20261218143256_live_view.sql) on top of every migration, undoes them with the rollback files
// (supabase/rollback/), applies them again, and prints what changed. After the rollback the two workspace functions must have the
// md5 that production has (append_work_event 2c50e02d8c8cff94d96a4b747aa0c948, append_workspace_event 9af4e2e686ce6e5b45bb74b04850c7b8,
// read from 0rqestra with pg_get_functiondef on 2026-12-16).
import path from "node:path"; import fs from "node:fs"; import { fileURLToPath, pathToFileURL } from "node:url";
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
if (!process.env.PG_BIN) { console.log("skipped: set PG_BIN (and PG_PORT)"); process.exit(0); }
const h = await import(pathToFileURL(path.join(repo, "supabase/tests/local/pg-harness.mjs")).href);
const db = await h.createDatabase("orqestra_rollback_check");
const run = (f) => db.psql(fs.readFileSync(path.join(repo, f), "utf8"));
const defs = () => db.psql(`select string_agg(p.proname||'='||md5(pg_get_functiondef(p.oid)), ' ' order by p.proname), string_agg(p.oid::regprocedure::text, '; ' order by p.oid::regprocedure::text) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where (n.nspname='private' and p.proname='append_workspace_event') or (n.nspname='public' and p.proname='append_work_event')`);
const cols = () => db.psql(`select string_agg(table_name||'.'||column_name, ',' order by table_name, column_name) from information_schema.columns where table_schema='public' and ((table_name='workspace_heads') or (table_name='shared_projects')) `);
const grants = () => db.psql(`select string_agg(grantee||':'||privilege_type||':'||routine_name, ',' order by grantee, routine_name) from information_schema.routine_privileges where routine_schema in ('public','private') and routine_name in ('append_work_event','append_workspace_event')`);
const objs = () => db.psql(`select to_regclass('public.live_notes')::text, (select count(*) from pg_proc where proname in ('add_live_note','decide_live_note','set_live_mode','announce_live_change','is_live_builder'))`);
try {
  // The live view migration is in supabase/migrations/ now (createDatabase applied it): take it off first, so that the base is the state without it.
  await run("supabase/rollback/20261218143256_live_view_rollback.sql");
  const base = { defs: await defs(), cols: await cols(), grants: await grants() };
  await run("supabase/proposed/20261216090000_stop_workspace_log_loop.sql");
  await run("supabase/migrations/20261218143256_live_view.sql");
  console.log("applied: defs differ =", base.defs !== await defs(), "| objs", await objs());
  await run("supabase/rollback/20261218143256_live_view_rollback.sql");
  await run("supabase/rollback/20261218143256_live_view_rollback.sql");
  console.log("after live rollback (twice): objs", await objs());
  await run("supabase/rollback/20261216090000_stop_workspace_log_loop_rollback.sql");
  const after = { defs: await defs(), cols: await cols(), grants: await grants() };
  const prod = "append_work_event=2c50e02d8c8cff94d96a4b747aa0c948 append_workspace_event=9af4e2e686ce6e5b45bb74b04850c7b8";
  const ok = after.defs.split("|")[0] === prod && base.cols === after.cols && base.grants === after.grants;
  console.log(ok ? "PASS: after the rollbacks the functions equal production's (md5), and columns and grants are as before" : `FAIL: defs ${after.defs.split("|")[0]} | columns same ${base.cols === after.cols} | grants same ${base.grants === after.grants}`);
  if (!ok) process.exitCode = 1;
  
  // and they can be applied again after a rollback
  await run("supabase/proposed/20261216090000_stop_workspace_log_loop.sql"); await run("supabase/migrations/20261218143256_live_view.sql");
  console.log("re-applied after rollback: ok");
} catch (e) { console.log("FAILED", String(e.message).slice(0, 900)); } finally { await db.drop(); }
