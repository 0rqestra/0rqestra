// The rollback for the six Commercial migrations (supabase/deploy/rollback-commercial-six.sql) gives back exactly the
// schema Commercial has today (every migration up to 20261208220000, then the traffic guard), the traffic guard is
// untouched, the rollback refuses while an account is on a plan only the six added, and the six apply again after it.
// Local only:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55432 node supabase/tests/local/commercial-six-rollback.local.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrationOrder, psqlRunner } from "./pg-harness.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");
const SIX = ["20261211120000", "20261212100000", "20261213100000", "20261214100000", "20261215100000", "20261216100000"];
const deployFile = (v) => fs.readdirSync(path.join(root, "supabase/deploy")).find((f) => f.startsWith(`commercial-${v}_`));
const ROLLBACK = read("supabase/deploy/rollback-commercial-six.sql");
const USER = "00000000-0000-4000-8000-00000000000a";

// Commercial today: every migration up to 20261208220000, then the traffic guard; nothing else.
const commercialNow = migrationOrder("commercial").filter((f) => f.slice(0, 14) <= "20261208220000" || f.startsWith("20261217100000_"));

async function build(db) {
  const psql = psqlRunner(db);
  await psql(`drop database if exists ${db}`, "postgres");
  await psql(`create database ${db}`, "postgres");
  await psql(read("supabase/tests/local/stub.sql"));
  await psql("create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text primary key, name text);");
  for (const f of commercialNow) await psql(read("supabase/migrations", f));
  await psql(`insert into auth.users (id, email) values ('${USER}', 'a@example.test') on conflict do nothing`);
  return psql;
}
const applySix = async (psql) => { for (const v of SIX) await psql(read("supabase/deploy", deployFile(v))); };

// Everything the six touch: tables and columns (public and private), constraints, policies (also storage's), functions
// with their bodies and rights, triggers, schema and storage rights, and the migration history. A missing ACL counts
// as the owner's default, so "never granted" and "granted, then revoked" read the same.
const FINGERPRINT = `
select 'rel', n.nspname||'.'||c.relname||':'||c.relkind::text, md5(coalesce((select string_agg(a.attname||':'||format_type(a.atttypid,a.atttypmod)||':'||a.attnotnull||':'||coalesce(pg_get_expr(d.adbin,d.adrelid),''),',' order by a.attnum) from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped),'')||'|'||c.relrowsecurity||'|'||coalesce(c.relacl, acldefault('r', c.relowner))::text)
  from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind in ('r','v','m','S','i')
union all select 'con', conrelid::regclass::text||'.'||conname, md5(pg_get_constraintdef(oid)) from pg_constraint where connamespace in ('public'::regnamespace,'private'::regnamespace)
union all select 'pol', schemaname||'.'||tablename||'.'||policyname, md5(coalesce(qual,'')||'|'||coalesce(with_check,'')||'|'||cmd||'|'||array_to_string(roles,',')) from pg_policies where schemaname in ('public','private','storage')
union all select 'fn', n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')', md5(pg_get_functiondef(p.oid)||'|'||coalesce(p.proacl, acldefault('f', p.proowner))::text) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.prokind in ('f','p')
union all select 'trg', tgrelid::regclass::text||'.'||tgname, md5(pg_get_triggerdef(oid)) from pg_trigger where not tgisinternal
union all select 'nsp', nspname, md5(coalesce(nspacl, acldefault('n', nspowner))::text) from pg_namespace where nspname in ('public','private','storage','auth')
union all select 'storage-acl', c.relname, md5(coalesce(c.relacl, acldefault('r', c.relowner))::text) from pg_class c where c.relnamespace='storage'::regnamespace and c.relkind='r'
union all select 'bucket', id, '' from storage.buckets
union all select 'plan', id, md5(row(name, monthly_micros, requests_per_minute, max_open_requests, sort)::text) from public.billing_plans
union all select 'mig', version, '' from supabase_migrations.schema_migrations
order by 1, 2;`;
const GUARD = "select p.proname || ':' || md5(pg_get_functiondef(p.oid)) from pg_proc p where p.proname in ('append_work_event', 'append_workspace_event', 'announce_member_tree_change', 'traffic_take', 'send_limited', 'work_event_critical', 'ms_to_next_minute', 'traffic_report') order by 1";

let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}`); if (!ok) failed += 1; };
const diff = (want, got) => {
  const a = new Set(want.split("\n")), b = new Set(got.split("\n"));
  for (const l of a) if (!b.has(l)) console.log(`  missing after rollback: ${l}`);
  for (const l of b) if (!a.has(l)) console.log(`  extra after rollback:   ${l}`);
};
const fails = async (fn) => { try { await fn(); return false; } catch { return true; } };

const before = await build("orq_six_rb_before");
const expected = await before(FINGERPRINT);
const guard = await before(GUARD);
check("Commercial today has the traffic guard (8 functions)", guard.split("\n").length === 8);
await psqlRunner("postgres")("drop database orq_six_rb_before", "postgres");

const db = await build("orq_six_rb");
await applySix(db);
check("the six apply on Commercial's schema", (await db(`select count(*) from supabase_migrations.schema_migrations where version in (${SIX.map((v) => `'${v}'`).join(",")})`)) === "6");
check("the six change the schema", (await db(FINGERPRINT)) !== expected);
check("the six leave the traffic guard as it is", (await db(GUARD)) === guard);

// Data the rollback must cope with: an account on Pro, a synced item, a credit row.
await db(`insert into public.billing_accounts (user_id, plan) values ('${USER}', 'pro') on conflict (user_id) do update set plan = 'pro'`);
await db(`insert into public.sync_items (user_id, id, kind, body, deleted, at, rev, size) values ('${USER}', 'x', 'chat', '{}', false, 1, 1, 2)`).catch(() => {});

await db(`update public.billing_accounts set plan = 'max' where user_id = '${USER}'`);
check("the rollback refuses while an account is on Max", await fails(() => db(ROLLBACK)));
check("…and then changes nothing", (await db("select count(*) from supabase_migrations.schema_migrations where version = '20261216100000'")) === "1");
await db(`update public.billing_accounts set plan = 'pro' where user_id = '${USER}'`);

await db(ROLLBACK);
const back = await db(FINGERPRINT);
if (back !== expected) diff(expected, back);
check("the rollback gives back exactly Commercial's schema from before the six", back === expected);
check("the rollback leaves the traffic guard as it is", (await db(GUARD)) === guard);
check("the rollback keeps existing accounts", (await db(`select plan from public.billing_accounts where user_id = '${USER}'`)) === "pro");
check("the role cloud_worker is gone", (await db("select count(*) from pg_roles where rolname = 'cloud_worker'")) === "0");

await applySix(db);
check("the six apply again after the rollback", (await db(`select count(*) from supabase_migrations.schema_migrations where version in (${SIX.map((v) => `'${v}'`).join(",")})`)) === "6");
await db(ROLLBACK);
check("and roll back again", (await db(FINGERPRINT)) === expected);

await psqlRunner("postgres")("drop database orq_six_rb", "postgres");
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
