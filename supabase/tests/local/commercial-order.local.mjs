// Commercial got the traffic guard (20261217100000) before the six migrations that still wait for approval
// (20261211120000 … 20261216100000). This check builds a database in exactly that order, with the generated
// deploy blocks that will be pasted into the SQL editor, and makes sure that the six:
//   - apply cleanly on top of the traffic guard,
//   - leave every function, trigger and grant of the traffic guard exactly as it was,
//   - end with the same schema as a database that got every migration in filename order.
// Local only:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55432 node supabase/tests/local/commercial-order.local.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrationOrder, psqlRunner } from "./pg-harness.mjs";
import { block } from "../../../tools/deploy-blocks/build.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const GUARD = "20261217100000_traffic_guard.sql";
const SIX = migrationOrder("commercial").filter((f) => f.slice(0, 14) > "20261208220000" && f !== GUARD);

// What the traffic guard owns: its functions (body, settings, grants) and the triggers that call them.
const GUARDED = ["append_work_event", "append_workspace_event", "announce_member_tree_change", "traffic_take", "send_limited", "work_event_critical", "ms_to_next_minute", "traffic_report"];
const guardPrint = (psql) =>
  psql(`
    select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || coalesce(p.proacl::text, 'default') || E'\\n' || pg_get_functiondef(p.oid)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.proname in (${GUARDED.map((f) => `'${f}'`).join(",")}) and n.nspname in ('public', 'private')
    union all
    select 'trigger ' || c.relname || '.' || t.tgname || ' ' || pg_get_triggerdef(t.oid)
      from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
      where not t.tgisinternal and p.proname in (${GUARDED.map((f) => `'${f}'`).join(",")})
    union all
    select 'table private.traffic_counts ' || coalesce(c.relacl::text, 'default') from pg_class c where c.oid = 'private.traffic_counts'::regclass
    order by 1`);
const fingerprint = (psql) => psql(read("supabase/tests/schema-fingerprint.sql"));

async function fresh(db) {
  const psql = psqlRunner(db);
  await psql(`drop database if exists ${db}`, "postgres");
  await psql(`create database ${db}`, "postgres");
  await psql(read("supabase/tests/local/stub.sql"));
  await psql("create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, name text);");
  return psql;
}
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${!ok && detail ? `\n${detail}` : ""}`);
  if (!ok) failed += 1;
};
const diff = (a, b) => {
  const x = new Set(a.split("\n")), y = new Set(b.split("\n"));
  return [...[...x].filter((l) => !y.has(l)).map((l) => `- ${l}`), ...[...y].filter((l) => !x.has(l)).map((l) => `+ ${l}`)].slice(0, 30).join("\n");
};

// Commercial as it is now: everything up to 20261208220000, then the traffic guard's deploy block.
const com = await fresh("orq_commercial_order");
for (const f of migrationOrder("commercial")) {
  if (SIX.includes(f)) continue;
  await com(f === GUARD ? read("supabase/deploy", `commercial-${f}`) : read("supabase/migrations", f));
}
const guardBefore = await guardPrint(com);
check("the traffic guard is in place before the six", guardBefore.includes("work:critical") && guardBefore.includes("send_limited"));

// The six deploy blocks, in their own order, as they would be pasted. A later migration without a committed block
// gets the block the generator would write for it (the migration and its history row in one transaction).
const pasted = (f) => fs.existsSync(path.join(root, "supabase/deploy", `commercial-${f}`))
  ? read("supabase/deploy", `commercial-${f}`)
  : block({ migration: f, project: "Commercial", ref: "pcvfhmoedimxzpvsybkh" });
for (const f of SIX) {
  try {
    await com(pasted(f));
    check(`${f} applies on top of the traffic guard`, true);
  } catch (e) {
    check(`${f} applies on top of the traffic guard`, false, String(e.message).slice(0, 400));
  }
}
const guardAfter = await guardPrint(com);
check("the six leave the traffic guard's functions, triggers and grants unchanged", guardAfter === guardBefore, diff(guardBefore, guardAfter));
const history = await com("select string_agg(version, ',' order by version) from supabase_migrations.schema_migrations where version > '20261208220000'");
check("the migration history lists all seven", history === [...SIX, GUARD].map((f) => f.slice(0, 14)).sort().join(","), history);

// The same schema as a database that got every migration in filename order.
const ref = await fresh("orq_filename_order");
for (const f of migrationOrder()) await ref(read("supabase/migrations", f));
const a = await fingerprint(com), b = await fingerprint(ref);
check("the end result equals filename order", a === b, diff(b, a));

await com("drop database if exists orq_commercial_order", "postgres");
await com("drop database if exists orq_filename_order", "postgres");
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
