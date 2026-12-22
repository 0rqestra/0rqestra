// The rollback for the traffic guard (supabase/deploy/rollback-commercial-20261217100000_traffic_guard.sql) gives back
// exactly the schema from before the migration, and the migration can be applied again afterwards. Local only:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55432 node supabase/tests/local/traffic-guard-rollback.local.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { psqlRunner } from "./pg-harness.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATION = "20261217100000_traffic_guard.sql";
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const migrations = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();

async function build(db, upTo) {
  const psql = psqlRunner(db);
  await psql(`drop database if exists ${db}`, "postgres");
  await psql(`create database ${db}`, "postgres");
  await psql(read("supabase/tests/local/stub.sql"));
  await psql("create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, name text);");
  for (const f of migrations) {
    if (f >= upTo) break;
    await psql(read("supabase/migrations", f));
  }
  return psql;
}
// The schema fingerprint (function bodies, tables, policies, triggers…) plus who may run the changed functions.
const fingerprint = async (psql) => `${await psql(read("supabase/tests/schema-fingerprint.sql"))}\n${await psql("select p.proname || ':' || coalesce(p.proacl::text, 'default') from pg_proc p where p.proname in ('append_work_event', 'append_workspace_event', 'announce_member_tree_change') order by 1")}`;
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) failed += 1; };

const before = await build("orq_rb_before", MIGRATION);
const expected = await fingerprint(before);
const after = await build("orq_rb_after", MIGRATION);
await after(read("supabase/deploy", `commercial-${MIGRATION}`));
check("the deploy block applies on the schema before it", (await after("select count(*) from supabase_migrations.schema_migrations where version = '20261217100000'")) === "1");
check("the migration changes the schema", (await fingerprint(after)) !== expected);
await after(read("supabase/deploy", `rollback-commercial-${MIGRATION}`));
const back = await fingerprint(after);
if (back !== expected) {
  const a = new Set(expected.split("\n")), b = new Set(back.split("\n"));
  for (const l of a) if (!b.has(l)) console.log(`  missing after rollback: ${l}`);
  for (const l of b) if (!a.has(l)) console.log(`  extra after rollback:   ${l}`);
}
check("the rollback gives back exactly the schema from before", back === expected);
check("the rollback removes the row in the migration history", (await after("select count(*) from supabase_migrations.schema_migrations where version = '20261217100000'")) === "0");
await after(read("supabase/deploy", `commercial-${MIGRATION}`));
check("the migration can be applied again after a rollback", (await after("select count(*) from supabase_migrations.schema_migrations where version = '20261217100000'")) === "1");
await psqlRunner("postgres")("drop database orq_rb_before; drop database orq_rb_after;");
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
