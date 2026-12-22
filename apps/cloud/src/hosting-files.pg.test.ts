// How the hosting worker reads a project's files for a deploy (supabase/migrations/20261221120000_hosting_files.sql) against a real
// PostgreSQL with every migration: only for a deploy it holds, only the files of that owner and project, only to read, only while its
// lease lasts; and that a worker acts only as itself.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/hosting-files.pg.test.ts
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

const lit = (v: unknown): string => (v === null || v === undefined ? "null" : typeof v === "number" ? String(v) : typeof v === "object" ? `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb` : `'${String(v).replace(/'/g, "''")}'`);
const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const claimsFor = (id: string, sub: string) => ({ role: "cloud_worker", worker_id: id, sub });
// A statement as a worker's token makes it: the role cloud_worker, and the token's claims.
const asWorker = async (id: string, sub: string, sql: string) =>
  lastLine(await db.psql(`begin; set local role cloud_worker; select set_config('request.jwt.claims', ${lit(JSON.stringify(claimsFor(id, sub)))}, true) is null; ${sql}; commit;`));
const call = (id: string, sub: string, fn: string, ...args: unknown[]) => asWorker(id, sub, `select to_jsonb(public.${fn}(${args.map(lit).join(", ")}))::text`);
// The names it can see, joined; "R:" marks the answer so an empty list is not mistaken for another line of output.
const seen = async (id: string, sub: string) =>
  (await asWorker(id, sub, "select 'R:' || coalesce(string_agg(name, ',' order by name), '') from storage.objects where bucket_id = 'cloud-projects'")).replace(/^R:/, "");
const asPerson = async (user: string, sql: string) => lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
const workerUser = async (): Promise<string> => {
  const id = randomUUID();
  await db.psql(`insert into auth.users (id, email) values ('${id}', '${id}@workers.test')`);
  return id;
};
// An admin signed in with a second factor (aal2), as the admin panel requires since 20261218120000_admin_aal2.sql.
const register = (id: string, user: string) =>
  db.psql(`begin; set local role authenticated; select set_config('request.jwt.claims', ${lit(JSON.stringify({ role: "authenticated", sub: ADMIN, aal: "aal2" }))}, true);
    select set_config('request.jwt.claim.sub', '${ADMIN}', true); select public.admin_cloud_worker_register('${id}', '${user}@workers.test', 30); commit;`);

describe.skipIf(!enabled)("how the hosting worker reads a project's files, in PostgreSQL", () => {
  let j1: string;
  let j2: string;
  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_hosting_files_test");
    ({ a: A, b: B, v: ADMIN } = h.USERS);
    await db.psql(`insert into private.admins (user_id) values ('${ADMIN}') on conflict do nothing;`);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.hosting_requests; delete from private.cloud_workers; delete from storage.objects where bucket_id = 'cloud-projects';
      update private.hosting_settings set enabled = true, max_pending = 5;
      insert into storage.objects (bucket_id, name) values
        ('cloud-projects', '${A}/p1/index.html'), ('cloud-projects', '${A}/p1/src/app.js'), ('cloud-projects', '${A}/p2/secret.txt'),
        ('cloud-projects', '${B}/p1/index.html'), ('cloud-projects', '${A}/p10/other.txt'), ('cloud-projects', '_runs/x/manifests/1.json');`);
    j1 = await workerUser();
    j2 = await workerUser();
    await register("w1", j1);
    await register("w2", j2);
  });
  const ask = (user: string, project: string, action = "deploy") => asPerson(user, `select public.hosting_request('${project}', '${action}')`);

  it("reads exactly the files of the owner and project of a deploy it holds, and nothing else", async () => {
    expect(await seen("w1", j1)).toBe("");
    await ask(A, "p1");
    expect(await seen("w1", j1)).toBe("");
    await call("w1", j1, "hosting_claim", "w1", 60);
    expect(await seen("w1", j1).then((s) => s.split(","))).toEqual([`${A}/p1/index.html`, `${A}/p1/src/app.js`]);
    // Not the same owner's other projects (p10 starts with p1), not another person's p1, not a run's folder.
    expect(await seen("w1", j1)).not.toMatch(/p2|p10|_runs/);
    expect(await seen("w1", j1)).not.toContain(B);
    // Another worker holds nothing.
    expect(await seen("w2", j2)).toBe("");
  });

  it("reads nothing for a stop, a start, a restart or a rollback, and nothing once the request is finished or its lease has run out", async () => {
    for (const action of ["stop", "start", "restart", "rollback"]) {
      await db.psql("delete from public.hosting_requests");
      await ask(A, "p1", action);
      await call("w1", j1, "hosting_claim", "w1", 60);
      expect(await seen("w1", j1), action).toBe("");
    }
    await db.psql("delete from public.hosting_requests");
    const id = await ask(A, "p1");
    await call("w1", j1, "hosting_claim", "w1", 60);
    expect(await seen("w1", j1)).not.toBe("");
    await db.psql("update public.hosting_requests set lease_until = now() - interval '1 second'");
    expect(await seen("w1", j1)).toBe("");
    await db.psql("update public.hosting_requests set lease_until = now() + interval '1 minute'");
    expect(await seen("w1", j1)).not.toBe("");
    expect(await call("w1", j1, "hosting_finish", id, "w1", "done", "ok")).toBe("true");
    expect(await seen("w1", j1)).toBe("");
  });

  it("can read but never write, change or delete what it reads", async () => {
    await ask(A, "p1");
    await call("w1", j1, "hosting_claim", "w1", 60);
    expect(await fails(asWorker("w1", j1, `insert into storage.objects (bucket_id, name) values ('cloud-projects', '${A}/p1/evil.js')`))).toMatch(/row-level security/);
    await asWorker("w1", j1, `update storage.objects set name = '${A}/p1/renamed.html' where name = '${A}/p1/index.html'`);
    await asWorker("w1", j1, `delete from storage.objects where name = '${A}/p1/index.html'`);
    expect(await db.psql(`select count(*) from storage.objects where name = '${A}/p1/index.html'`)).toMatch(/1/);
    expect(await db.psql(`select count(*) from storage.objects where name like '${A}/p1/%'`)).toMatch(/2/);
  });

  it("acts only as the worker its token names, and a person or an anonymous caller cannot use the worker functions", async () => {
    await ask(A, "p1");
    expect(await fails(call("w1", j1, "hosting_claim", "w2", 60))).toMatch(/worker_not_allowed/);
    expect(await fails(call("w2", j2, "hosting_claim", "w1", 60))).toMatch(/worker_not_allowed/);
    expect(await fails(call("w3", await workerUser(), "hosting_claim", "w3", 60))).toMatch(/worker_not_allowed/);
    const claimed = JSON.parse(await call("w1", j1, "hosting_claim", "w1", 60)) as { id: string };
    expect(await fails(call("w2", j2, "hosting_finish", claimed.id, "w2", "done", "x"))).toMatch(/.*/);
    expect(await call("w2", j2, "hosting_finish", claimed.id, "w2", "done", "x")).toBe("false");
    expect(await fails(call("w2", j2, "hosting_finish", claimed.id, "w1", "done", "x"))).toMatch(/worker_not_allowed/);
    expect(await call("w1", j1, "hosting_finish", claimed.id, "w1", "done", "ok")).toBe("true");
    // The worker can ask whether a person may open a project (the gateway runs beside it), but cannot ask for hosting or change access.
    expect(await call("w1", j1, "hosting_check", A, "p1", A, null)).toMatch(/"allow": (true|false)/);
    expect(await fails(call("w1", j1, "hosting_request", "p1", "deploy"))).toMatch(/permission denied/);
    expect(await fails(call("w1", j1, "hosting_set_access", "p1", "public"))).toMatch(/permission denied/);
    expect(await fails(call("w1", j1, "hosting_create_link", "p1", 60, null))).toMatch(/permission denied/);
    expect(await fails(asPerson(A, "select public.hosting_claim('w1', 60)"))).toMatch(/permission denied/);
  });

  it("is switched off with the worker's registration", async () => {
    await ask(A, "p1");
    await call("w1", j1, "hosting_claim", "w1", 60);
    expect(await seen("w1", j1)).not.toBe("");
    await db.psql("update private.cloud_workers set revoked_at = now() where id = 'w1'");
    expect(await fails(seen("w1", j1))).toMatch(/worker_not_allowed/);
  });
});
