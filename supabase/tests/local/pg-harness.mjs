// A real PostgreSQL with every migration applied, for the Live Sync phase 3 tests (local only: CI has no
// PostgreSQL). Set PG_BIN to the folder with psql (e.g. C:\Program Files\PostgreSQL\18\bin) and PG_PORT.
// The server must trust local connections for the user postgres.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");

export const pgConfigured = () => Boolean(process.env.PG_BIN);

export function psqlRunner(db) {
  const bin = process.env.PG_BIN ? path.join(process.env.PG_BIN, process.platform === "win32" ? "psql.exe" : "psql") : "psql";
  const port = process.env.PG_PORT ?? "5432";
  return (sql, database = db) =>
    new Promise((resolve, reject) => {
      const p = spawn(bin, ["-h", process.env.PG_HOST ?? "localhost", "-p", port, "-U", "postgres", "-d", database, "-v", "ON_ERROR_STOP=1", "-q", "-At", "-f", "-"], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err.trim() || `psql exited ${code}`))));
      p.stdin.end(sql);
    });
}

export const USERS = {
  a: "00000000-0000-4000-8000-00000000000a", // project owner ("edwin")
  b: "00000000-0000-4000-8000-00000000000b", // editor ("seastick")
  v: "00000000-0000-4000-8000-00000000000c", // viewer
  x: "00000000-0000-4000-8000-00000000000d", // outsider, owner of another team
};
export const PROJECTS = { p1: "10000000-0000-4000-8000-000000000001", p2: "10000000-0000-4000-8000-000000000002" };
const TEAMS = { t1: "20000000-0000-4000-8000-000000000001", t2: "20000000-0000-4000-8000-000000000002" };

// The migrations in the order a database got them. "commercial": Commercial got the traffic guard
// (20261217100000) right after 20261208220000, before the six migrations that are still waiting for approval
// (0rqestra-ops/docs/driftsattning-logg.md). "dev": only what migration-environments.json declares for Dev, so that e.g.
// Commercial's worker check is not there and Dev's own is made. Anything else: filename order, every migration.
export function migrationOrder(order) {
  const files = fs.readdirSync(path.join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
  if (order === "dev") {
    const { migrations } = JSON.parse(fs.readFileSync(path.join(root, "supabase/migration-environments.json"), "utf8"));
    return files.filter((f) => migrations[f]?.environments.includes("dev"));
  }
  if (order !== "commercial") return files;
  const early = (f) => f.slice(0, 14) <= "20261208220000" || f.startsWith("20261217100000_");
  return [...files.filter(early), ...files.filter((f) => !early(f))];
}

// Creates the database, the Supabase stand-in, every migration in order, and two teams.
export async function createDatabase(db, beforeMigration, runner = psqlRunner) {
  const psql = runner(db);
  await psql(`drop database if exists ${db}`, "postgres");
  await psql(`create database ${db}`, "postgres");
  await psql(fs.readFileSync(path.join(here, "stub.sql"), "utf8"));
  const files = migrationOrder(process.env.PG_MIGRATION_ORDER);
  for (const f of files) {
    await beforeMigration?.(f, psql);
    await psql(fs.readFileSync(path.join(root, "supabase/migrations", f), "utf8"));
  }
  // PG_PROPOSED=a.sql,b.sql: proposals from supabase/proposed/ on top, to test them before anyone applies them.
  for (const f of (process.env.PG_PROPOSED ?? "").split(",").filter(Boolean)) {
    await psql(fs.readFileSync(path.join(root, "supabase/proposed", path.basename(f)), "utf8"));
  }
  const U = USERS;
  await psql(`
    insert into auth.users (id, email) values ('${U.a}', 'edwin@example.test'), ('${U.b}', 'seastick@example.test'), ('${U.v}', 'viewer@example.test'), ('${U.x}', 'outsider@example.test');
    insert into public.profiles (user_id, username) values ('${U.a}', 'edwin'), ('${U.b}', 'seastick'), ('${U.v}', 'viewer'), ('${U.x}', 'outsider');
    insert into public.teams (id, name, owner_id) values ('${TEAMS.t1}', 'Team', '${U.a}'), ('${TEAMS.t2}', 'Other team', '${U.x}');
    insert into public.team_members (team_id, user_id, role, email) values
      ('${TEAMS.t1}', '${U.a}', 'owner', 'edwin@example.test'), ('${TEAMS.t1}', '${U.b}', 'member', 'seastick@example.test'),
      ('${TEAMS.t1}', '${U.v}', 'viewer', 'viewer@example.test'), ('${TEAMS.t2}', '${U.x}', 'owner', 'outsider@example.test');
    insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values
      ('${PROJECTS.p1}', '${TEAMS.t1}', 'Shared app', 'acme', 'app', '${U.a}'), ('${PROJECTS.p2}', '${TEAMS.t1}', 'Second project', 'acme', 'site', '${U.a}');
  `);
  return { psql, migrations: files.length, drop: () => psql(`drop database if exists ${db}`, "postgres") };
}

// Supabase Vault is not in this database: a stand-in with the same functions and view, for the tests that store a secret. It does not encrypt.
export const standInVault = (psql) =>
  psql(`create schema if not exists vault;
    create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, description text, secret text not null);
    create function vault.create_secret(new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null) returns uuid language sql as $$ insert into vault.secrets (name, description, secret) values (new_name, new_description, new_secret) returning id $$;
    create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null, new_description text default null, new_key_id uuid default null) returns void language sql as $$ update vault.secrets set secret = coalesce(new_secret, secret) where id = secret_id $$;
    create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;`);

// How the API runs a function ("public.name(type, ...)"): PostgREST opens a read-only transaction for one that is marked stable or immutable, also for a
// POST, and a read-write one only for a volatile one (https://docs.postgrest.org/en/v14/references/transactions.html). Plain SQL does not tell the difference.
export async function apiMode(psql, fn) {
  return (await psql(`select provolatile from pg_proc where oid = '${fn}'::regprocedure`)).trim() === "v" ? "read write" : "read only";
}

// The public functions that the API would run read-only although they write, themselves or through a function they call: every call that reaches the write
// fails there. None is allowed.
export async function readOnlyWriters(psql) {
  const out = await psql(String.raw`with recursive f as (
      select p.oid, n.nspname ns, p.proname nm, p.provolatile vol, regexp_replace(p.prosrc, '--[^\n]*', '', 'g') src
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private') and p.prokind = 'f'),
    writes as (select oid from f where src ~* '\m(insert\s+into|update\s+(public|private|storage|vault|auth)\.|delete\s+from|for\s+update)' or src ~* 'vault\.(create|update)_secret'),
    calls as (select a.oid caller, b.oid callee from f a join f b on a.oid <> b.oid and a.src ~ ('\m' || b.ns || '\.' || b.nm || '\M')),
    reach(root, at, path) as (
      select oid, oid, array[oid] from f where vol <> 'v' and ns = 'public'
      union all select r.root, c.callee, r.path || c.callee from reach r join calls c on c.caller = r.at where not c.callee = any(r.path))
    select distinct root::regprocedure::text from reach where at in (select oid from writes) order by 1`);
  return out.split(/\r?\n/).filter(Boolean);
}

const literal = (v) => {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return `array[${v.map((x) => `'${x.replace(/'/g, "''")}'`).join(",")}]::text[]`;
  if (typeof v === "object") return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
  return `'${String(v).replace(/'/g, "''")}'`;
};

// The app's rpc(fn, args) for one signed-in user, as PostgREST would run it: role authenticated, the
// user's id as auth.uid(), one transaction per call. Errors come back as the database message. aal ("aal1" or
// "aal2") puts the session's assurance level in the token's claims, as Supabase does: the admin_* functions need
// "aal2" (20261218120000_admin_aal2.sql).
export function rpcAs(psql, user, aal) {
  if (aal !== undefined && !/^aal[12]$/.test(aal)) throw new Error("bad aal");
  const claims = aal ? ` select set_config('request.jwt.claims', '${JSON.stringify({ sub: user, role: "authenticated", aal })}', true);` : "";
  return async (fn, args) => {
    if (!/^[a-z_]+$/.test(fn)) throw new Error("bad function");
    const named = Object.entries(args).map(([k, v]) => `${k} => ${literal(v)}`).join(", ");
    const out = await psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true);${claims} select (public.${fn}(${named}))::text; commit;`);
    return JSON.parse(out.split(/\r?\n/).filter(Boolean).pop());
  };
}
