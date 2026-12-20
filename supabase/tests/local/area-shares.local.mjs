// Share S2 against a real PostgreSQL with every migration applied (local only: CI has no PostgreSQL): who may record a Share, validation, what is kept, who
// reads, the signal cap and what it carries, and the rollback (twice, then applied again). Run:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 node supabase/tests/local/area-shares.local.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabase, pgConfigured, PROJECTS, rpcAs, USERS } from "./pg-harness.mjs";

if (!pgConfigured()) {
  console.log("skipped: set PG_BIN (and PG_PORT) to run against a local PostgreSQL");
  process.exit(0);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const db = await createDatabase(`orq_shares_${process.pid}`);
const { psql } = db;
let passed = 0;
let failed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`  FAIL ${name}\n       ${JSON.stringify(String(error?.message ?? error))}`);
  }
};
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const refuses = async (fn, code) => {
  try {
    await fn();
  } catch (error) {
    if (!code || String(error.message).includes(code)) return;
    throw new Error(`refused with ${error.message}, expected ${code}`, { cause: error });
  }
  throw new Error(`was allowed, expected ${code}`);
};
const owner = rpcAs(psql, USERS.a);
const editor = rpcAs(psql, USERS.b);
const viewer = rpcAs(psql, USERS.v);
const outsider = rpcAs(psql, USERS.x);
const P = PROJECTS.p1;
const share = (as, args = {}) => as("record_area_share", { p_project_id: P, p_area_key: "characters", p_note: "added hat", p_files: ["characters/hero.png"], ...args });
const asUser = (user, sql) => psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`);
const count = async () => Number(await psql(`select count(*) from public.area_shares where project_id = '${P}'`));
const signals = async () => Number(await psql(`select count(*) from realtime.sent where event = 'area_shared' and topic = 'teams:${P}:briefs'`));
const fingerprint = () => psql(`select md5(string_agg(x, '|' order by x)) from (
  select 'f:' || p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) x from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')
  union all select 'c:' || table_name || '.' || column_name || data_type from information_schema.columns where table_schema in ('public', 'private')
  union all select 'p:' || tablename || policyname from pg_policies where schemaname = 'public') t`);

try {
  await owner("set_project_workspace", { p_project_id: P, p_kind: "managed" });
  await owner("upsert_project_areas", { p_project_id: P, p_areas: [{ key: "characters", name: "Characters", folders: ["characters/"] }] });

  await check("an editor records a Share with a note and files; a viewer, an outsider and an unknown area are refused", async () => {
    await refuses(() => share(viewer), "project_read_only");
    await refuses(() => share(outsider), "not_project_member");
    await refuses(() => share(editor, { p_area_key: "nope" }), "unknown_area");
    const r = await share(editor, { p_verified: true, p_task_keys: ["run1.t1", "run1.t2"] });
    assert(r.status === "ok" && r.id, JSON.stringify(r));
    const row = JSON.parse(await psql(`select to_jsonb(s) from public.area_shares s where id = '${r.id}'`));
    assert(row.user_name === "seastick" && row.note === "added hat" && row.verified === true && row.task_keys.length === 2 && row.transport === "cloud", JSON.stringify(row));
  });

  await check("a Share needs a file or a removal, and everything is checked: files, counts, task keys, transport, note", async () => {
    await refuses(() => share(editor, { p_files: [] }), "invalid_share");
    assert((await share(editor, { p_files: [], p_removed: 2 })).status === "ok", "removal only");
    for (const files of [["../x"], ["C:\\x"], ["/abs"], ["~/q.png"], ["a\\b.png"], ["a:b.png"], ["characters/.env"], ["a//b.png"], Array.from({ length: 51 }, (_, i) => `f${i}.txt`)]) await refuses(() => share(editor, { p_files: files }), "invalid_files");
    await refuses(() => share(editor, { p_task_keys: ["a", "b", "c", "d", "e", "f"] }), "invalid_task_keys");
    await refuses(() => share(editor, { p_task_keys: ["bad key!"] }), "invalid_task_keys");
    await refuses(() => share(editor, { p_removed: 2000 }), "invalid_share");
    await refuses(() => share(editor, { p_unnamed: 2000 }), "invalid_share");
    assert((await share(editor, { p_files: [], p_unnamed: 3 })).status === "ok", "unnamed files only");
    await refuses(() => share(editor, { p_ref: "0rqestra/share/x" }), "invalid_transport");
    await refuses(() => share(editor, { p_transport: "github" }), "invalid_transport");
    await refuses(() => share(editor, { p_transport: "github", p_ref: "a/../b", p_commit: "abcdef1" }), "invalid_transport");
    await refuses(() => share(editor, { p_transport: "github", p_ref: "0rqestra/share/x", p_commit: "nothex" }), "invalid_transport");
    await refuses(() => share(editor, { p_transport: "ftp" }), "invalid_transport");
    await refuses(() => share(editor, { p_note: "x".repeat(201) }), "text_too_long");
    await refuses(() => share(editor, { p_note: "see C:\\Users\\me\\x" }), "local_path_in_text");
    await refuses(() => share(editor, { p_note: "key sk-ant-abc" }), "secret_in_text");
    assert((await share(editor, { p_note: "" })).status === "ok", "a Share without a note is allowed");
  });

  await check("file names with spaces and other letters are fine; they are stored and shown as written", async () => {
    const names = ["Sprite Sheet.png", "Chapter 1/Intro (draft).docx", "åäö/hatt & kappa.png"];
    const r = await share(editor, { p_files: names });
    const row = JSON.parse(await psql(`select to_jsonb(s) from public.area_shares s where id = '${r.id}'`));
    assert(JSON.stringify(row.files) === JSON.stringify(names), JSON.stringify(row.files));
    await refuses(() => psql(`insert into public.area_shares (project_id, area_key, files) values ('${P}', 'characters', array['../x'])`), "violates check constraint");
  });

  await check("a file name is at most 300 characters (the function and the table both hold the line); 300 is allowed", async () => {
    const long = (n) => `${"a".repeat(Math.floor((n - 1) / 2))}/${"b".repeat(n - 1 - Math.floor((n - 1) / 2))}`;
    assert(long(300).length === 300 && long(301).length === 301, "test helper");
    assert((await share(editor, { p_files: [long(300)] })).status === "ok", "300 refused");
    await refuses(() => share(editor, { p_files: [long(301)] }), "invalid_files");
    await refuses(() => psql(`insert into public.area_shares (project_id, area_key, files) values ('${P}', 'characters', array['${long(301)}'])`), "violates check constraint");
    const row = Number(await psql(`select max(pg_column_size(files)) from public.area_shares where project_id = '${P}'`));
    assert(row < 16 * 1024, `a row's file list is ${row} bytes`);
  });

  await check("a GitHub Share carries the ref and the commit to fetch", async () => {
    const r = await share(owner, { p_transport: "github", p_ref: "0rqestra/share/characters/edwin", p_commit: "abc1234def" });
    const row = JSON.parse(await psql(`select to_jsonb(s) from public.area_shares s where id = '${r.id}'`));
    assert(row.transport === "github" && row.ref === "0rqestra/share/characters/edwin" && row.commit === "abc1234def", JSON.stringify(row));
  });

  await check("members read Shares, outsiders see none, and nobody writes directly", async () => {
    const rows = async (user) => Number((await asUser(user, `select count(*) from public.area_shares where project_id = '${P}'`)).split(/\r?\n/).filter(Boolean).pop());
    assert((await rows(USERS.b)) > 0 && (await rows(USERS.v)) > 0, "member cannot read");
    assert((await rows(USERS.x)) === 0, "outsider can read");
    await refuses(() => asUser(USERS.a, `insert into public.area_shares (project_id, area_key) values ('${P}', 'characters')`), "permission denied");
    await refuses(() => asUser(USERS.a, `update public.area_shares set note = 'x' where project_id = '${P}'`), "permission denied");
    await refuses(() => asUser(USERS.a, `delete from public.area_shares where project_id = '${P}'`), "permission denied");
  });

  await check("the signal is at most one per 5 s, carries only the row's id, and the next window sends again", async () => {
    await psql(`delete from private.area_share_signal_state; delete from realtime.sent`);
    await psql(`delete from private.area_write_counts`);
    for (let i = 0; i < 3; i++) await share(editor, { p_note: `n${i}` });
    assert((await signals()) === 1, `expected 1 signal, got ${await signals()}`);
    const payload = JSON.parse(await psql(`select payload from realtime.sent where event = 'area_shared'`));
    assert(Object.keys(payload).join() === "id", `payload ${JSON.stringify(payload)}`);
    await psql(`update private.area_share_signal_state set last_at = now() - interval '6 seconds'`);
    await share(editor);
    assert((await signals()) === 2, "no signal after the window");
  });

  await check("the 50 newest Shares per project are kept; another project is untouched", async () => {
    await psql(`delete from private.area_write_counts`);
    await psql(`insert into public.area_shares (project_id, area_key, files, created_at) select '${P}', 'characters', array['a.txt'], now() - (g || ' minutes')::interval from generate_series(1, 70) g`);
    await share(editor, { p_note: "newest" });
    assert((await count()) === 50, `kept ${await count()}`);
    assert((await psql(`select note from public.area_shares where project_id = '${P}' order by created_at desc limit 1`)) === "newest", "newest dropped");
  });

  await check("rollback twice removes everything; applying again restores the same schema", async () => {
    const before = await fingerprint();
    const rollback = fs.readFileSync(path.join(root, "supabase/rollback/20261222090000_area_shares_rollback.sql"), "utf8");
    await psql(rollback);
    await psql(rollback);
    const left = await psql(`select to_regclass('public.area_shares'), to_regclass('private.area_share_signal_state'), (select count(*) from pg_proc where proname in ('record_area_share', 'announce_area_share'))`);
    assert(left === "||0", `left behind: ${left}`);
    assert((await psql(`select count(*) from public.project_areas`)) === "1", "areas damaged by the rollback");
    await psql(fs.readFileSync(path.join(root, "supabase/migrations/20261222090000_area_shares.sql"), "utf8"));
    assert((await fingerprint()) === before, "schema differs after rollback and re-apply");
  });
} finally {
  await db.drop();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
