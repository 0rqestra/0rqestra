// Project secrets for hosting (supabase/migrations/20261222120000_hosting_secrets.sql) against a real PostgreSQL with every migration. Supabase Vault is
// not in this database, so a stand-in with the same functions and view is put in: it proves who may do what and where a value can and cannot be seen,
// not that Vault encrypts (that was checked on Dev itself, docs/hosting-dev-worker-och-arbetsrum.md).
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/hosting-secrets.pg.test.ts
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a" | "b" | "v" | "x", string>;
  standInVault(psql: Psql): Promise<string>;
  apiMode(psql: Psql, fn: string): Promise<"read write" | "read only">;
  readOnlyWriters(psql: Psql): Promise<string[]>;
}

const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;
let V: string;
let X: string;
const TEAM = "60000000-0000-4000-8000-000000000001";
const S = "60000000-0000-4000-8000-000000000002";
const HOSTED = `${S}-0123456789abcdef`;
const VALUE = "sk_live_THE-SECRET-VALUE-1234567890";
const W = "f0000000-0000-4000-8000-0000000000a1";

const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const q = (v: unknown): string => (v === null || v === undefined ? "null" : `'${String(v).replace(/'/g, "''")}'`);
const asUser = async (user: string, sql: string) => lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
const asService = async (sql: string) => lastLine(await db.psql(`begin; set local role service_role; ${sql}; commit;`));
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const set = (user: string, name = "STRIPE_KEY", value = VALUE, project = HOSTED, shared: string | null = S) => asUser(user, `select public.hosting_secret_set(${q(project)}, ${q(name)}, ${q(value)}, ${shared ? q(shared) : "null"})::text`);
const list = (user: string, project = HOSTED, shared: string | null = S) => asUser(user, `select coalesce(string_agg(name || ':' || version, ','), '-') from public.hosting_secrets_list(${q(project)}, ${shared ? q(shared) : "null"})`);

describe.skipIf(!enabled)("hosting secrets, in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_hosting_secrets_test");
    ({ a: A, b: B, v: V, x: X } = h.USERS);
    await h.standInVault(db.psql);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.hosting_secrets; delete from vault.secrets; delete from public.hosting_requests; delete from public.hosting_audit; delete from public.hosted_projects;
      delete from public.shared_projects; delete from public.teams where id = '${TEAM}';
      update private.hosting_settings set enabled = true, max_pending = 5;
      insert into public.teams (id, name, owner_id) values ('${TEAM}', 'Team', '${A}');
      insert into public.team_members (team_id, user_id, role, email) values ('${TEAM}', '${A}', 'owner', 'a@x.test'), ('${TEAM}', '${B}', 'member', 'b@x.test'), ('${TEAM}', '${V}', 'viewer', 'v@x.test') on conflict do nothing;
      insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${S}', '${TEAM}', 'Padel', 'acme', 'padel', '${A}');`);
  });

  it("lets an editor of the shared project set, replace and remove a value, and shows the names and versions but never the value", async () => {
    expect(JSON.parse(await set(B))).toEqual({ name: "STRIPE_KEY", version: 1, scope: "runtime" });
    expect(await list(A)).toBe("STRIPE_KEY:1");
    expect(JSON.parse(await set(A, "STRIPE_KEY", "another-value-9876"))).toMatchObject({ version: 2 });
    expect(await list(B)).toBe("STRIPE_KEY:2");
    // The value is in Vault once, replaced, and nowhere a person or the app could read it.
    expect(lastLine(await db.psql("select count(*) from vault.secrets"))).toBe("1");
    expect(lastLine(await db.psql("select secret from vault.secrets"))).toBe("another-value-9876");
    expect(await asUser(B, `select public.hosting_secret_delete(${q(HOSTED)}, 'STRIPE_KEY', ${q(S)})`)).toBe("t");
    expect(lastLine(await db.psql("select count(*) from vault.secrets"))).toBe("0");
    expect(await list(A)).toBe("-");
    expect(await asUser(A, `select public.hosting_secret_delete(${q(HOSTED)}, 'NOPE', ${q(S)})`)).toBe("f");
  });

  it("is not for viewers, outsiders or the public, and no role can read the table, the audit's values or a Vault secret", async () => {
    expect(await fails(set(V))).toMatch(/You can view this project but not change it/);
    expect(await fails(list(V))).toMatch(/You can view this project but not change it/);
    expect(await fails(set(X))).toMatch(/not_project_member/);
    expect(await fails(db.psql(`begin; set local role anon; select public.hosting_secret_set('x', 'A_B', 'v'); commit;`))).toMatch(/permission denied/);
    await set(B);
    for (const role of ["anon", "authenticated", "service_role"]) {
      expect(await fails(db.psql(`begin; set local role ${role}; select count(*) from public.hosting_secrets; commit;`)), role).toMatch(/permission denied/);
    }
    for (const role of ["anon", "authenticated"]) expect(await fails(db.psql(`begin; set local role ${role}; select * from vault.decrypted_secrets; commit;`)), role).toMatch(/permission denied/);
    // The audit says which variable changed and when, and never what it was set to.
    expect(lastLine(await db.psql(`select count(*) from public.hosting_audit where event = 'secret_set' and detail::text like '%STRIPE_KEY%'`))).toBe("1");
    expect(lastLine(await db.psql(`select count(*) from public.hosting_audit where detail::text like '%THE-SECRET-VALUE%'`))).toBe("0");
  });

  it("works for the owner of a private project alone, and not for someone else's", async () => {
    expect(JSON.parse(await set(A, "API_KEY", VALUE, "padel", null))).toMatchObject({ version: 1 });
    expect(await list(A, "padel", null)).toBe("API_KEY:1");
    expect(await list(B, "padel", null)).toBe("-");
    // B has their own project of the same name: it is a different one.
    await set(B, "API_KEY", "b-value-1234", "padel", null);
    expect(await list(B, "padel", null)).toBe("API_KEY:1");
    expect(lastLine(await db.psql("select count(*) from vault.secrets"))).toBe("2");
  });

  // As the API runs it, not as plain SQL does: it failed before 20261223140000 (supabase/tests/local/pg-harness.mjs, apiMode).
  it("shows the names through the API before the project was ever hosted, shared or a person's own", async () => {
    const mode = await h.apiMode(db.psql, "public.hosting_secrets_list(text, uuid)");
    const viaApi = async (user: string, sql: string) => lastLine(await db.psql(`begin transaction ${mode}; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
    expect(await viaApi(B, `select count(*) from public.hosting_secrets_list('${HOSTED}', '${S}')`)).toBe("0");
    expect(await viaApi(A, "select count(*) from public.hosting_secrets_list('padel')")).toBe("0");
    await set(B);
    expect(await viaApi(A, `select name from public.hosting_secrets_list('${HOSTED}', '${S}')`)).toBe("STRIPE_KEY");
    expect(await fails(viaApi(V, `select * from public.hosting_secrets_list('${HOSTED}', '${S}')`))).toMatch(/You can view this project but not change it/);
  });

  it("leaves no function that the API runs read-only and that writes", async () => {
    expect(await h.readOnlyWriters(db.psql)).toEqual([]);
  });

  it("refuses names that would change how the worker or the box behaves, and values that are empty or too large", async () => {
    for (const name of ["PATH", "NODE_OPTIONS", "LD_PRELOAD", "HTTP_PROXY", "HTTPS_PROXY", "NPM_CONFIG_REGISTRY", "ORQ_HOSTING_SECRET", "DOCKER_HOST", "stripe", "1BAD", "HAS-DASH", "A".repeat(65), "", "PORT", "BASH_ENV", "JAVA_TOOL_OPTIONS"]) {
      expect(await fails(set(B, name)), name).toMatch(/hosting_secret_bad_name/);
    }
    for (const name of ["NODE_ENV", "STRIPE_SECRET_KEY", "DATABASE_URL", "A"]) expect(JSON.parse(await set(B, name, "ok-value")), name).toMatchObject({ name });
    expect(await fails(set(B, "BIG", ""))).toMatch(/hosting_secret_bad_value/);
    expect(await fails(set(B, "BIG", "x".repeat(8193)))).toMatch(/hosting_secret_bad_value/);
    expect(JSON.parse(await set(B, "BIG", "x".repeat(8192)))).toMatchObject({ version: 1 });
  });

  it("holds at most 50 variables for a project", async () => {
    for (let i = 0; i < 49; i += 1) await set(B, `VAR_${i}`, `v${i}`);
    expect(JSON.parse(await set(B, "LAST_ONE", "v"))).toMatchObject({ version: 1 });
    expect(await fails(set(B, "ONE_TOO_MANY", "v"))).toMatch(/hosting_secret_too_many/);
    expect(JSON.parse(await set(B, "LAST_ONE", "changed"))).toMatchObject({ version: 2 });
  });

  it("gives a worker the values of a project it has served, only to that worker, only through the worker's own functions", async () => {
    await set(B);
    const owner = lastLine(await db.psql(`select owner_id from public.hosted_projects where project_id = '${HOSTED}'`));
    const get = (worker: string) => asService(`select public.hosting_secrets_for_project('${worker}', '${owner}', '${HOSTED}')::text`);
    // Nobody has served it yet.
    expect(await fails(get("w1"))).toMatch(/hosting_no_such_project/);
    await asUser(B, `select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy')`);
    await asService("select public.hosting_claim('w1', 60)");
    expect(JSON.parse(await get("w1"))).toEqual({ runtime: { STRIPE_KEY: VALUE } });
    expect(await fails(get("w2"))).toMatch(/hosting_no_such_project/);
    // Once done it still may (a crash restart needs them), another project's values never.
    await db.psql("update public.hosting_requests set status = 'done', finished_at = now()");
    expect(JSON.parse(await get("w1"))).toEqual({ runtime: { STRIPE_KEY: VALUE } });
    expect(await fails(asService(`select public.hosting_secrets_for_project('w1', '${owner}', '${S}-fedcba9876543210')`))).toMatch(/hosting_no_such_project/);
    for (const role of ["anon", "authenticated"]) expect(await fails(db.psql(`begin; set local role ${role}; select public.hosting_secrets_for_project('w1', '${owner}', '${HOSTED}'); commit;`)), role).toMatch(/permission denied/);
  });

  it("removes the values from Vault when the hosted project goes", async () => {
    await set(B);
    await set(B, "OTHER_KEY", "x-value-1");
    expect(lastLine(await db.psql("select count(*) from vault.secrets"))).toBe("2");
    await db.psql(`delete from public.hosted_projects where project_id = '${HOSTED}'`);
    expect(lastLine(await db.psql("select count(*) from vault.secrets"))).toBe("0");
    expect(lastLine(await db.psql("select count(*) from public.hosting_secrets"))).toBe("0");
  });

  it("can be taken out again, with its values, and put back", async () => {
    await set(B);
    const fs = await import("node:fs");
    await db.psql(fs.readFileSync(path.resolve("supabase/deploy/rollback-20261222120000_hosting_secrets.sql"), "utf8"));
    expect(lastLine(await db.psql("select to_regclass('public.hosting_secrets') is null"))).toBe("t");
    expect(lastLine(await db.psql("select count(*) from vault.secrets"))).toBe("0");
    await db.psql(fs.readFileSync(path.resolve("supabase/migrations/20261222120000_hosting_secrets.sql"), "utf8"));
    expect(JSON.parse(await set(B))).toMatchObject({ version: 1 });
    expect(W).toBeTruthy();
    // What 20261223130000 and 20261223140000 change on top of it: how one function each is marked, nothing else, and back again.
    const run = (f: string) => db.psql(fs.readFileSync(path.resolve(f), "utf8"));
    const marked = async () => (await db.psql("select string_agg(provolatile::text, '' order by proname) from pg_proc where proname in ('hosting_secrets_for_project', 'hosting_secrets_list')")).trim();
    const rest = () => db.psql(`select md5(string_agg(replace(replace(pg_get_functiondef(oid), ' STABLE SECURITY', ' SECURITY'), ' VOLATILE SECURITY', ' SECURITY') || proowner || proacl::text, '|' order by oid::regprocedure::text))
      from pg_proc where pronamespace in ('public'::regnamespace, 'private'::regnamespace) and prokind = 'f'`);
    const before = await rest();
    expect(await marked()).toBe("ss");
    await run("supabase/migrations/20261223130000_hosting_secrets_volatile.sql");
    expect(await marked()).toBe("vs");
    await run("supabase/migrations/20261223140000_hosting_secrets_list_volatile.sql");
    expect(await marked()).toBe("vv");
    expect(await rest()).toBe(before);
    await run("supabase/deploy/rollback-20261223140000_hosting_secrets_list_volatile.sql");
    expect(await marked()).toBe("vs");
    expect(await rest()).toBe(before);
    await run("supabase/migrations/20261223140000_hosting_secrets_list_volatile.sql");
  });
});
