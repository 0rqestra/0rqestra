// Cloud Production in PostgreSQL (supabase/migrations/20261216100000_cloud_production.sql): worker tokens bound to a
// registered worker, storage only for the runs a worker holds, the kill switch and revoking a worker. Requests are
// made as PostgREST makes them: the role from the token and the token's claims in request.jwt.claims.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/cloud-production.pg.test.ts
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a" | "b" | "v" | "x", string>;
}

const enabled = Boolean(process.env.PG_BIN);
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;
let ADMIN: string;

const lit = (v: unknown): string =>
  v === null || v === undefined ? "null" : typeof v === "number" ? String(v) : typeof v === "boolean" ? String(v)
    : Array.isArray(v) ? `array[${v.map((x) => `'${String(x).replace(/'/g, "''")}'`).join(",")}]::text[]`
    : typeof v === "object" ? `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb` : `'${String(v).replace(/'/g, "''")}'`;
const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const result = (out: string) => (out.split(/\r?\n/).find((l) => l.startsWith("R:")) ?? "R:null").slice(2);
const as = (role: string, claims: Record<string, unknown>) => async <T = unknown>(fn: string, ...args: unknown[]): Promise<T> => {
  const out = await db.psql(`begin; set local role ${role}; select set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true);
    select set_config('request.jwt.claim.sub', ${lit(String(claims.sub ?? ""))}, true);
    select 'R:' || coalesce(to_jsonb(public.${fn}(${args.map(lit).join(", ")}))::text, 'null'); commit;`);
  return JSON.parse(result(out)) as T;
};
// sql: one select of one text column; its value comes back.
const sqlAs = async (role: string, claims: Record<string, unknown>, sql: string) =>
  result(await db.psql(`begin; set local role ${role}; select set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true);
    select 'R:' || coalesce((${sql})::text, ''); commit;`));
// A statement that changes data; returns psql's output (with -At: the returned values).
const execAs = (claims: Record<string, unknown>, stmt: string) =>
  db.psql(`begin; set local role cloud_worker; select set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true) is null; ${stmt}; commit;`);
const person = (user: string) => as("authenticated", { role: "authenticated", sub: user });
// An admin signed in with a second factor: the admin_* functions need "aal2" (20261218120000_admin_aal2.sql).
const admin = (user: string) => as("authenticated", { role: "authenticated", sub: user, aal: "aal2" });
const service = as("service_role", { role: "service_role" });
// A worker's session token as Supabase Auth makes it with the access token hook: the worker's own auth user (sub),
// the role cloud_worker and the worker's id.
const worker = (id: string, sub: string) => as("cloud_worker", { role: "cloud_worker", worker_id: id, sub });
const one = async (sql: string) => lastLine(await db.psql(sql));
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const start = (user: string, project = "p1") => person(user)<string>("cloud_run_start", project, "Build a page", 200_000, [], null, {});
// A Supabase Auth user made for a worker alone (Dashboard → Authentication → Users → Add user).
const workerUser = async (): Promise<string> => {
  const id = randomUUID();
  await db.psql(`insert into auth.users (id, email) values ('${id}', '${id}@workers.test')`);
  return id;
};
const register = (id: string, user: string, days = 30) => admin(ADMIN)("admin_cloud_worker_register", id, `${user}@workers.test`, days);
const hook = async (user: string, claims: Record<string, unknown> = { role: "authenticated", sub: user, aud: "authenticated" }) =>
  JSON.parse(await one(`select public.cloud_access_token_hook(${lit(JSON.stringify({ user_id: user, claims, authentication_method: "password" }))}::jsonb)::text`)) as Record<string, unknown>;

describe.skipIf(!enabled)("Cloud Production in PostgreSQL", () => {
  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_cloud_production_test");
    ({ a: A, b: B, v: ADMIN } = h.USERS);
    await db.psql(`
      insert into private.admins (user_id) values ('${ADMIN}') on conflict do nothing;
      insert into public.billing_testers (user_id) values ('${A}'), ('${B}') on conflict do nothing;
      insert into public.billing_accounts (user_id, balance_micros) values ('${A}', 5000000), ('${B}', 5000000)
        on conflict (user_id) do update set balance_micros = excluded.balance_micros;
      insert into public.sync_items (user_id, id, kind, body, at, rev) values ('${A}', 'p1', 'project', '{}', 1, 1), ('${B}', 'p1', 'project', '{}', 1, 1);
      update private.cloud_settings set max_concurrent = 5, runs_per_day = 100;
    `);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.cloud_runs; delete from private.cloud_workers; delete from storage.objects where bucket_id = 'cloud-projects';
      update private.cloud_settings set enabled = true, stopped_reason = null, stopped_at = null;`);
  });

  it("a worker acts only with its own registered, valid token, and only as itself", async () => {
    const jti = await workerUser();
    // Not registered: refused even with a valid signature (the role claim alone is not enough).
    expect(await fails(worker("w1", jti)("cloud_run_claim", "w1", 120))).toMatch(/worker_not_allowed/);
    expect(await fails(as("cloud_worker", { role: "cloud_worker" })("cloud_run_claim", "w1", 120))).toMatch(/worker_not_allowed/);
    // Only an admin registers tokens.
    expect(await fails(admin(A)("admin_cloud_worker_register", "w1", `${jti}@workers.test`, 30))).toMatch(/not_admin/);
    expect(await fails(register("w1", jti, 200))).toMatch(/bad_days/);
    await register("w1", jti);
    await register("w2", await workerUser());
    const run = await start(A);
    const claimed = await worker("w1", jti)<{ id: string }>("cloud_run_claim", "w1", 120);
    expect(claimed.id).toBe(run);
    // As another worker: refused (it could otherwise heartbeat, finish or take tokens for that worker's runs).
    expect(await fails(worker("w1", jti)("cloud_run_heartbeat", run, "w2", 120))).toMatch(/worker_not_allowed/);
    expect(await fails(worker("w1", jti)("cloud_run_claim", "w2", 120))).toMatch(/worker_not_allowed/);
    // Another worker's token for this worker's run: refused by the run itself (not its lease).
    expect(await fails(worker("w2", "00000000-0000-4000-8000-000000000000")("cloud_run_heartbeat", run, "w2", 120))).toMatch(/worker_not_allowed/);
    expect(await worker("w1", jti)("cloud_run_heartbeat", run, "w1", 120)).toEqual({ stop: false });
    const token = await worker("w1", jti)<string>("cloud_run_token", run, "w1", 600);
    expect(await service<{ user_id: string }>("gateway_run_token", token)).toMatchObject({ user_id: A, run_id: run });

    // Moved to a new account: the new one works, the old stops at once, even with a token that has not run out.
    const next = await workerUser();
    await register("w1", next);
    expect(await fails(worker("w1", jti)("cloud_run_heartbeat", run, "w1", 120))).toMatch(/worker_not_allowed/);
    expect(await worker("w1", next)("cloud_run_heartbeat", run, "w1", 120)).toEqual({ stop: false });
    // Expiry.
    await db.psql(`update private.cloud_workers set expires_at = now() - interval '1 second' where id = 'w1'`);
    expect(await fails(worker("w1", next)("cloud_run_heartbeat", run, "w1", 120))).toMatch(/worker_not_allowed/);
    expect(await service("gateway_run_token", token)).toBeNull();
    // People cannot call the worker functions, nor the ones moved out of the way.
    expect(await fails(person(A)("cloud_run_claim", "w1", 120))).toMatch(/permission denied/);
    expect(await fails(db.psql(`begin; set local role cloud_worker; select private.cloud_run_claim('w1', 120); commit;`))).toMatch(/permission denied/);
  });

  it("a worker reaches only the files of the runs it holds now", async () => {
    const j1 = await workerUser();
    const j2 = await workerUser();
    await register("w1", j1);
    await register("w2", j2);
    const runA = await start(A);
    await worker("w1", j1)("cloud_run_claim", "w1", 120);
    const runB = await start(B);
    await worker("w2", j2)("cloud_run_claim", "w2", 120);
    await db.psql(`insert into storage.objects (bucket_id, name) values
      ('cloud-projects', '${A}/p1/index.html'), ('cloud-projects', '${A}/p2/secret.txt'), ('cloud-projects', '_runs/${runA}/manifests/1.json'),
      ('cloud-projects', '${B}/p1/index.html'), ('cloud-projects', '_runs/${runB}/manifests/1.json');`);
    const seen = (id: string, jti: string) => sqlAs("cloud_worker", { role: "cloud_worker", worker_id: id, sub: jti },
      "select coalesce(string_agg(name, ',' order by name), '') from storage.objects where bucket_id = 'cloud-projects'");
    expect((await seen("w1", j1)).split(",").sort()).toEqual([`${A}/p1/index.html`, `_runs/${runA}/manifests/1.json`].sort());
    expect((await seen("w2", j2)).split(",").sort()).toEqual([`${B}/p1/index.html`, `_runs/${runB}/manifests/1.json`].sort());
    // Writing outside its runs is refused; inside is allowed.
    const write = async (name: string) => lastLine(await execAs({ role: "cloud_worker", worker_id: "w1", sub: j1 },
      `insert into storage.objects (bucket_id, name) values ('cloud-projects', '${name}') returning name`));
    expect(await fails(write(`${B}/p1/evil.js`))).toMatch(/row-level security/);
    expect(await fails(write(`_runs/${runB}/manifests/2.json`))).toMatch(/row-level security/);
    expect(await write(`${A}/p1/new.js`)).toBe(`${A}/p1/new.js`);
    // Deleting another person's file is not possible (the row is not even visible).
    await execAs({ role: "cloud_worker", worker_id: "w1", sub: j1 }, `delete from storage.objects where name = '${B}/p1/index.html'`);
    expect(await one(`select count(*) from storage.objects where name = '${B}/p1/index.html'`)).toBe("1");
    // When the run is over, the worker reaches none of it.
    await worker("w1", j1)("cloud_run_finish", runA, "w1", "done", "ok", {});
    expect(await seen("w1", j1)).toBe("");
    // A revoked worker reaches nothing.
    await admin(ADMIN)("admin_cloud_worker_revoke", "w2", "test");
    expect(await fails(seen("w2", j2))).toMatch(/worker_not_allowed/);
  });

  it("the kill switch stops new runs, queued runs, running runs and their AI at once, and comes back on", async () => {
    const j = await workerUser();
    await register("w1", j);
    const running = await start(A);
    await worker("w1", j)("cloud_run_claim", "w1", 120);
    const token = await worker("w1", j)<string>("cloud_run_token", running, "w1", 600);
    const queued = await start(B);
    expect(await service("gateway_run_token", token)).not.toBeNull();

    expect(await fails(admin(A)("admin_cloud_kill", "costs"))).toMatch(/not_admin/);
    expect(await fails(admin(ADMIN)("admin_cloud_kill", " "))).toMatch(/reason_needed/);
    expect(await admin(ADMIN)("admin_cloud_kill", "Unexpected costs")).toEqual({ cancelled: 1, stopping: 1 });
    // AI: refused at once. The container: told to stop at its next heartbeat. Nothing new is taken or started.
    expect(await service("gateway_run_token", token)).toBeNull();
    expect(await worker("w1", j)("cloud_run_heartbeat", running, "w1", 120)).toEqual({ stop: true });
    expect(await fails(worker("w1", j)("cloud_run_token", running, "w1", 600))).toMatch(/cloud_off/);
    expect(await one(`select status from public.cloud_runs where id = '${queued}'`)).toBe("cancelled");
    expect(await fails(start(A))).toMatch(/cloud_off/);
    await db.psql(`update public.cloud_runs set status = 'queued', finished_at = null where id = '${queued}'`);
    expect(await worker("w1", j)("cloud_run_claim", "w1", 120)).toBeNull();
    expect(await admin(ADMIN)<{ enabled: boolean; stopped_reason: string; workers: { id: string; runs: number }[] }>("admin_cloud_status"))
      .toMatchObject({ enabled: false, stopped_reason: "Unexpected costs", workers: [{ id: "w1", runs: 1 }] });

    await admin(ADMIN)("admin_cloud_resume");
    expect(await worker("w1", j)<{ id: string }>("cloud_run_claim", "w1", 120)).toMatchObject({ id: queued });
  });

  it("the database owner can use the kill switch from the SQL editor; the service role and workers cannot", async () => {
    // Supabase's SQL editor: the owner, no role set and no request.
    expect(JSON.parse(await one(`select public.admin_cloud_kill('From the SQL editor')::text`))).toEqual({ cancelled: 0, stopping: 0 });
    expect(JSON.parse(await one(`select public.admin_cloud_status()::text`))).toMatchObject({ enabled: false, stopped_reason: "From the SQL editor" });
    await one(`select public.admin_cloud_resume()::text`);
    expect(await one(`select enabled from private.cloud_settings`)).toBe("t");
    // Not by a key that only reads and writes data, nor by a worker, nor by the owner acting for a request.
    expect(await fails(service("admin_cloud_kill", "x"))).toMatch(/permission denied|not_admin/);
    const w = await workerUser();
    await register("w1", w);
    expect(await fails(worker("w1", w)("admin_cloud_kill", "x"))).toMatch(/permission denied|not_admin/);
    expect(await fails(db.psql(`begin; select set_config('request.jwt.claims', '{"role":"authenticated","sub":"${A}"}', true); select public.admin_cloud_kill('x'); commit;`))).toMatch(/not_admin/);
    expect(await one(`select enabled from private.cloud_settings`)).toBe("t");
  });

  it("revoking a worker fails its runs and ends its run tokens", async () => {
    const j = await workerUser();
    await register("w1", j);
    const run = await start(A);
    await worker("w1", j)("cloud_run_claim", "w1", 120);
    const token = await worker("w1", j)<string>("cloud_run_token", run, "w1", 600);
    expect(await fails(admin(A)("admin_cloud_worker_revoke", "w1", "x"))).toMatch(/not_admin/);
    expect(await admin(ADMIN)("admin_cloud_worker_revoke", "w1", "Machine may be compromised")).toEqual({ worker: "w1", runs_failed: 1 });
    expect(await service("gateway_run_token", token)).toBeNull();
    expect(await one(`select status || ' ' || coalesce(worker, '-') from public.cloud_runs where id = '${run}'`)).toBe("failed -");
    expect(await fails(worker("w1", j)("cloud_run_claim", "w1", 120))).toMatch(/worker_not_allowed/);
    // The person sees why (the summary is one of the columns they can read).
    expect(await one(`select summary from public.cloud_runs where id = '${run}'`)).toMatch(/operator for safety/);
  });

  it("the access token hook gives the cloud_worker role only to a registered, valid worker's own account", async () => {
    const w = await workerUser();
    // Everyone else: the claims come back exactly as they were.
    const plain = { user_id: A, claims: { role: "authenticated", sub: A, aud: "authenticated" }, authentication_method: "password" };
    expect(JSON.parse(await one(`select public.cloud_access_token_hook(${lit(JSON.stringify(plain))}::jsonb)::text`))).toEqual(plain);
    expect(await hook(w)).toMatchObject({ claims: { role: "authenticated" } });
    // A broken event changes nothing and does not stop the sign-in.
    const odd = { user_id: "not-a-uuid", claims: { role: "authenticated" } };
    expect(JSON.parse(await one(`select public.cloud_access_token_hook(${lit(JSON.stringify(odd))}::jsonb)::text`))).toEqual(odd);

    await register("w1", w, 30);
    const c = (await hook(w)).claims as Record<string, unknown>;
    expect(c).toMatchObject({ role: "cloud_worker", worker_id: "w1", sub: w, aud: "authenticated" });
    expect(Number(c.worker_until)).toBeGreaterThan(Date.now() / 1000 + 29 * 86_400);
    // Revoked or run out: anon, which reaches nothing of the worker's.
    await admin(ADMIN)("admin_cloud_worker_revoke", "w1", "test");
    expect(await hook(w)).toMatchObject({ claims: { role: "anon" } });
    await register("w1", w, 30);
    await db.psql(`update private.cloud_workers set expires_at = now() - interval '1 second' where id = 'w1'`);
    expect(await hook(w)).toMatchObject({ claims: { role: "anon" } });
    // People and the worker's own token cannot call the hook; only Supabase Auth can.
    expect(await fails(person(A)("cloud_access_token_hook", { user_id: A, claims: {} }))).toMatch(/permission denied/);
    expect(await fails(worker("w1", w)("cloud_access_token_hook", { user_id: w, claims: {} }))).toMatch(/permission denied/);
  });

  it("a worker is never a person's account, and revoking it ends its sessions", async () => {
    // An admin, a person with credits, an unknown address and an account that already is another worker are refused.
    expect(await fails(admin(ADMIN)("admin_cloud_worker_register", "w1", await one(`select email from auth.users where id = '${ADMIN}'`), 30))).toMatch(/not_a_worker_account/);
    expect(await fails(admin(ADMIN)("admin_cloud_worker_register", "w1", await one(`select email from auth.users where id = '${A}'`), 30))).toMatch(/not_a_worker_account/);
    expect(await fails(admin(ADMIN)("admin_cloud_worker_register", "w1", "nobody@workers.test", 30))).toMatch(/unknown_user/);
    const w = await workerUser();
    await register("w1", w);
    expect(await fails(register("w2", w))).toMatch(/user_is_another_worker/);
    // Sessions (and with them the refresh tokens) are deleted, so the worker cannot renew its token.
    await db.psql(`create table if not exists auth.sessions (id uuid primary key, user_id uuid not null);
      insert into auth.sessions values ('${randomUUID()}', '${w}'), ('${randomUUID()}', '${A}');`);
    await admin(ADMIN)("admin_cloud_worker_revoke", "w1", "test");
    expect(await one(`select count(*) from auth.sessions where user_id = '${w}'`)).toBe("0");
    expect(await one(`select count(*) from auth.sessions where user_id = '${A}'`)).toBe("1");
    await db.psql(`drop table auth.sessions`);
  });
});
