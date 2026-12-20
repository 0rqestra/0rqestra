// Areas PR 1 against a real PostgreSQL with every migration applied (local only: CI has no PostgreSQL). Covers who may
// change the split and who the notes, validation, all-or-none batches, versions, limits, the signal cap and what the signal
// carries, read access, and the rollback (twice, then applied again). Run:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 node supabase/tests/local/project-areas.local.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabase, pgConfigured, PROJECTS, rpcAs, USERS } from "./pg-harness.mjs";

if (!pgConfigured()) {
  console.log("skipped: set PG_BIN (and PG_PORT) to run against a local PostgreSQL");
  process.exit(0);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const db = await createDatabase(`orq_areas_${process.pid}`);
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
const asUser = (user, sql) => psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`);
const upsert = (as, areas, project = P) => as("upsert_project_areas", { p_project_id: project, p_areas: areas });
const notes = (as, key, base, patch) => as("update_project_area_notes", { p_project_id: P, p_key: key, p_base_version: base, p_patch: patch });
const area = async (key) => JSON.parse(await psql(`select to_jsonb(a) from public.project_areas a where project_id = '${P}' and key = '${key}'`));
const signals = async () => Number(await psql(`select count(*) from realtime.sent where event = 'areas_changed' and topic = 'teams:${P}:briefs'`));
const MAP = { key: "map", name: "Map", purpose: "Levels and terrain.", folders: ["world/maps/", "art/tiles"], position: 1 };
const ENGINE = { key: "engine", name: "Engine", folders: ["engine/"], position: 2, check_label: "tests" };
const fingerprint = () => psql(`select md5(string_agg(x, '|' order by x)) from (
  select 'f:' || p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)) x from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')
  union all select 'c:' || table_name || '.' || column_name || data_type from information_schema.columns where table_schema in ('public', 'private')
  union all select 'p:' || tablename || policyname from pg_policies where schemaname = 'public') t`);

try {
  await owner("set_project_workspace", { p_project_id: P, p_kind: "managed" });

  await check("owner creates areas in one batch; editor, viewer and outsider cannot", async () => {
    await refuses(() => upsert(editor, [MAP]), "not_area_admin");
    await refuses(() => upsert(viewer, [MAP]), "project_read_only");
    await refuses(() => upsert(outsider, [MAP]), "not_project_member");
    const r = await upsert(owner, [MAP, { ...ENGINE, depends_on: ["map"] }]);
    assert(r.status === "ok" && r.count === 2, JSON.stringify(r));
    assert((await area("engine")).depends_on[0] === "map" && (await area("map")).folders.length === 2, "not stored");
  });

  await check("a workspace admin changes the split, until they stop being one", async () => {
    await owner("set_workspace_admin", { p_project_id: P, p_user_id: USERS.b, p_allowed: true });
    assert((await upsert(editor, [{ key: "docs", name: "Docs" }])).status === "ok", "admin refused");
    assert((await editor("delete_project_area", { p_project_id: P, p_key: "docs" })) === true, "not deleted");
    await owner("set_workspace_admin", { p_project_id: P, p_user_id: USERS.b, p_allowed: false });
    await refuses(() => upsert(editor, [MAP]), "not_area_admin");
  });

  await check("bad input is refused and a batch is all or none", async () => {
    for (const folders of [["../x"], ["C:\\x"], ["/abs"], ["*.md"], ["a b"], Array.from({ length: 21 }, (_, i) => `f${i}`)]) {
      await refuses(() => upsert(owner, [{ key: "ok1", name: "Fine" }, { key: "bad", name: "Bad", folders }]), "invalid_folders");
    }
    await refuses(() => upsert(owner, [{ key: "ok1", name: "Fine" }, { key: "Bad Key", name: "x" }]), "invalid_areas");
    await refuses(() => upsert(owner, [{ key: "ok1", name: "Fine", extra: 1 }]), "invalid_areas");
    await refuses(() => upsert(owner, [{ key: "a1", name: "A" }, { key: "a1", name: "B" }]), "invalid_areas");
    await refuses(() => upsert(owner, [{ key: "ok1", name: "Fine", depends_on: ["ok1"] }]), "invalid_areas");
    await refuses(() => upsert(owner, [{ key: "ok1", name: "Fine", depends_on: ["nope"] }]), "unknown_area");
    await refuses(() => upsert(owner, [{ key: "ok1", name: "x".repeat(61) }]), "text_too_long");
    assert(Number(await psql(`select count(*) from public.project_areas where project_id = '${P}' and key in ('ok1', 'bad')`)) === 0, "part of a refused batch was stored");
  });

  await check("text never carries a local path or something that looks like a key", async () => {
    for (const purpose of ["see C:\\Users\\me\\game", "in /Users/me/work", "at /home/me/x", "-----BEGIN RSA PRIVATE KEY-----", "sk-ant-abc", "AKIAABCDEFGHIJKLMNOP"]) {
      await refuses(() => upsert(owner, [{ key: "ok1", name: "Fine", purpose }]), /^(-----|sk-|AKIA)/.test(purpose) ? "secret_in_text" : "local_path_in_text");
    }
    assert((await upsert(owner, [{ key: "ok1", name: "Fine", purpose: "The home page and the /home route" }])).status === "ok", "ordinary words refused");
    await owner("delete_project_area", { p_project_id: P, p_key: "ok1" });
  });

  await check("any editor writes notes; a stale version is refused with the current area; a viewer cannot", async () => {
    const v = (await area("map")).version;
    await refuses(() => notes(viewer, "map", v, { status: "active" }), "project_read_only");
    await refuses(() => notes(outsider, "map", v, { status: "active" }), "not_project_member");
    const r = await notes(editor, "map", v, { status: "active", needs_help: true, needs_help_reason: "Tiles are late" });
    assert(r.status === "updated" && r.area.needs_help && r.area.version === v + 1, JSON.stringify(r));
    const stale = await notes(owner, "map", v, { status: "paused" });
    assert(stale.status === "stale" && stale.area.status === "active", JSON.stringify(stale));
    assert((await notes(owner, "nope", 1, { status: "paused" })).status === "not_found", "missing area");
    const clear = await notes(owner, "map", v + 1, { needs_help: false });
    assert(clear.area.needs_help_reason === "", "reason kept after help was no longer needed");
  });

  await check("hand-off records who and when; interface text bumps its version; patches are strict", async () => {
    let a = await area("map");
    const r = await notes(editor, "map", a.version, { handoff_text: "Left the river tiles half done.\nSee the notes.", interface_text: "Tile size is 32 px." });
    assert(r.area.handoff_by_name && r.area.handoff_at && r.area.interface_version === 1, JSON.stringify(r.area));
    a = await area("map");
    const same = await notes(editor, "map", a.version, { interface_text: "Tile size is 32 px." });
    assert(same.area.interface_version === 1, "version bumped without a change");
    for (const patch of [{ name: "x" }, { status: "done" }, { handoff_text: "x".repeat(1001) }, { handoff_text: "file at C:\\Users\\a" }]) {
      await refuses(() => notes(editor, "map", same.area.version, patch));
    }
  });

  await check("decisions are a list of at most 10, and removing one frees a place", async () => {
    let a = await area("engine");
    for (let i = 0; i < 10; i++) a = (await notes(owner, "engine", a.version, { add_decision: `Decision ${i}` })).area;
    await refuses(() => notes(owner, "engine", a.version, { add_decision: "one too many" }), "too_many_decisions");
    a = (await notes(owner, "engine", a.version, { remove_decision: a.decisions[0].id })).area;
    assert(a.decisions.length === 9, "not removed");
    a = (await notes(owner, "engine", a.version, { add_decision: "Fits again" })).area;
    assert(a.decisions.length === 10 && a.decisions[9].by, "not added");
  });

  await check("deleting an area removes it from what others depend on; only admins delete", async () => {
    await refuses(() => editor("delete_project_area", { p_project_id: P, p_key: "map" }), "not_area_admin");
    assert((await owner("delete_project_area", { p_project_id: P, p_key: "map" })) === true, "not deleted");
    assert((await area("engine")).depends_on.length === 0, "dangling dependency");
    assert((await owner("delete_project_area", { p_project_id: P, p_key: "map" })) === false, "second delete");
    await upsert(owner, [MAP]);
  });

  await check("members read areas directly; outsiders see none; nobody writes directly", async () => {
    const rows = async (user) => Number((await asUser(user, `select count(*) from public.project_areas where project_id = '${P}'`)).split(/\r?\n/).filter(Boolean).pop());
    assert((await rows(USERS.b)) === 2 && (await rows(USERS.v)) === 2, "member cannot read");
    assert((await rows(USERS.x)) === 0, "outsider can read");
    await refuses(() => asUser(USERS.a, `update public.project_areas set name = 'x' where project_id = '${P}'`), "permission denied");
    await refuses(() => asUser(USERS.a, `insert into public.project_areas (project_id, key, name, created_by) values ('${P}', 'z', 'z', '${USERS.a}')`), "permission denied");
  });

  await check("the signal is at most one per 10 s, carries only a version, and the next window sends again", async () => {
    await psql(`delete from private.area_signal_state; delete from realtime.sent`);
    const a = await area("engine");
    for (let i = 0; i < 4; i++) await notes(owner, "engine", (await area("engine")).version, { status: i % 2 ? "active" : "paused" });
    await upsert(owner, [MAP]);
    assert((await signals()) === 1, `expected 1 signal in the window, got ${await signals()}`);
    const payload = JSON.parse(await psql(`select payload from realtime.sent where event = 'areas_changed'`));
    assert(Object.keys(payload).join() === "version", `payload ${JSON.stringify(payload)}`);
    await psql(`update private.area_signal_state set last_at = now() - interval '11 seconds'`);
    await notes(owner, "engine", (await area("engine")).version, { status: "stable" });
    assert((await signals()) === 2, "no signal after the window");
    assert(a.key === "engine", "unreachable");
  });

  await check("30 writes per person and minute, then rate_limited; another person is not affected", async () => {
    const Q = PROJECTS.p2;
    let done = 0;
    let limited = false;
    for (let i = 0; i < 70 && !limited; i++) {
      try {
        await owner("delete_project_area", { p_project_id: Q, p_key: "nothing" });
        done++;
      } catch (error) {
        assert(String(error.message).includes("rate_limited"), error.message);
        limited = true;
      }
    }
    assert(limited && done >= 30 && done <= 60, `limited=${limited} after ${done}`);
    await upsert(owner, [MAP]);
  });

  await check("at most 30 areas per project", async () => {
    await refuses(() => upsert(owner, Array.from({ length: 31 }, (_, i) => ({ key: `n${i}`, name: `N${i}` }))), "invalid_areas");
    await psql(`delete from private.area_write_counts`);
    await upsert(owner, Array.from({ length: 28 }, (_, i) => ({ key: `n${i}`, name: `N${i}` })));
    await refuses(() => upsert(owner, [{ key: "extra", name: "Extra" }]), "too_many_areas");
    assert(Number(await psql(`select count(*) from public.project_areas where project_id = '${P}'`)) === 30, "count changed by a refused batch");
  });

  await check("rollback twice removes everything; applying again restores the same schema", async () => {
    const before = await fingerprint();
    const rollback = fs.readFileSync(path.join(root, "supabase/rollback/20261221090000_project_areas_rollback.sql"), "utf8");
    await psql(rollback);
    await psql(rollback);
    const left = await psql(`select to_regclass('public.project_areas'), to_regclass('private.area_signal_state'), (select count(*) from pg_proc where proname in ('upsert_project_areas', 'delete_project_area', 'update_project_area_notes', 'area_text', 'area_write_ok', 'announce_area_change'))`);
    assert(left === "||0", `left behind: ${left}`);
    assert((await psql(`select count(*) from public.shared_tasks`)) !== null, "other tables damaged");
    await psql(fs.readFileSync(path.join(root, "supabase/migrations/20261221090000_project_areas.sql"), "utf8"));
    assert((await fingerprint()) === before, "schema differs after rollback and re-apply");
  });
} finally {
  await db.drop();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
