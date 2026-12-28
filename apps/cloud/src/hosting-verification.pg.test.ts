// Trying again after a failed deploy, and who repairs a failed version (supabase/migrations/20261228100000_hosting_verification.sql),
// against a real PostgreSQL with every migration.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/hosting-verification.pg.test.ts
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a" | "b" | "v" | "x", string>;
  PROJECTS: Record<"p1", string>;
}

const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;
let SHARED: string;
let APP: string;

const lines = (out: string) => out.split(/\r?\n/).filter(Boolean);
const one = async (sql: string) => lines(await db.psql(sql)).pop() ?? "";
const auto = async () => Number(lines(await db.psql(`begin; set local role service_role; select public.hosting_auto_deploy('w1', 20); commit;`)).pop());
const edit = (seq: number, ago: number) => db.psql(`
  insert into public.workspace_heads (project_id, seq) values ('${SHARED}', ${seq}) on conflict (project_id) do update set seq = excluded.seq;
  insert into public.workspace_events (project_id, seq, op_id, kind, path, sha256, size, created_at)
  values ('${SHARED}', ${seq}, gen_random_uuid(), 'file.put', 'server.js', repeat('a', 64), 1, now() - interval '${ago} seconds')`);
const status = (json: object) => db.psql(`insert into public.hosting_status (owner_id, project_id, status) values ('${A}', '${APP}', '${JSON.stringify(json)}')
  on conflict (owner_id, project_id) do update set status = excluded.status`);
const deployed = (ago: number) => db.psql(`insert into public.hosting_requests (owner_id, project_id, action, requested_by, status, created_at)
  values ('${A}', '${APP}', 'deploy', '${B}', 'failed', now() - interval '${ago} seconds')`);
// A signed-in person calling a function: the answer, or the error.
const as = async (user: string, sql: string) => lines(await db.psql(`begin; set local role authenticated; set local request.jwt.claim.sub = '${user}'; ${sql}; commit;`)).pop() ?? "";
const claim = async (user: string, attempt: number, signature = "missing_file match.js", revision = 7) =>
  JSON.parse(await as(user, `select public.hosting_repair_claim('${SHARED}', '${APP}', ${attempt}, ${revision}, '${signature}')`)) as { claimed: boolean; recent: { attempt: number; signature: string }[] };

describe.skipIf(!enabled)("verified delivery, in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_hosting_verification_test");
    ({ a: A, b: B } = h.USERS);
    SHARED = h.PROJECTS.p1;
    APP = `${SHARED}-0123456789abcdef`;
    await db.psql(`insert into public.project_workspaces (project_id, kind, status, created_by) values ('${SHARED}', 'managed', 'ready', '${A}')
      on conflict (project_id) do update set kind = 'managed', endpoint = null, status = 'ready'`);
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql("delete from public.hosting_repairs; delete from public.hosted_projects; delete from public.hosting_requests; delete from public.hosting_status; delete from public.workspace_events; delete from public.workspace_heads");
    await db.psql("update private.hosting_settings set enabled = true, auto_deploy = true");
    await db.psql(`insert into public.hosted_projects (owner_id, project_id, access, shared_project_id) values ('${A}', '${APP}', 'shared', '${SHARED}')`);
  });

  it("tries a failed first deploy again once its files have changed, not before", async () => {
    await edit(4, 300);
    await deployed(200);
    await status({ state: "failed", workspaceVersion: null, failure: { kind: "missing_file", revision: 4 } });
    expect(await auto()).toBe(0);
    await edit(5, 60);
    expect(await auto()).toBe(1);
    expect(await one("select requested_by from public.hosting_requests where status = 'queued'")).toBe(B);
    expect(await auto()).toBe(0);
  });

  it("does not try a failed deploy whose files are unknown, and leaves a stopped app alone", async () => {
    await edit(5, 60);
    await deployed(200);
    await status({ state: "failed", workspaceVersion: null, failure: { kind: "start", revision: null } });
    expect(await auto()).toBe(0);
    await status({ state: "stopped", workspaceVersion: 3 });
    expect(await auto()).toBe(0);
  });

  it("gives a failed version to one computer only, and tells each what has been tried", async () => {
    expect((await claim(B, 2)).claimed).toBe(true);
    expect((await claim(B, 2)).claimed).toBe(false);
    expect((await claim(A, 2)).claimed).toBe(false);
    const next = await claim(A, 3, "checks join-by-code", 9);
    expect(next.claimed).toBe(true);
    expect(next.recent.map((r) => [r.attempt, r.signature])).toEqual([[3, "checks join-by-code"], [2, "missing_file match.js"]]);
  });

  it("starts the count again after a version that passed", async () => {
    await claim(B, 2);
    await as(B, `select public.hosting_repair_reset('${SHARED}', '${APP}')`);
    expect((await claim(B, 2)).recent).toHaveLength(1);
  });

  it("keeps only the latest claims of an app", async () => {
    await db.psql(`insert into public.hosting_repairs (project_id, shared_project_id, attempt, revision, signature, claimed_by, claimed_at)
      select '${APP}', '${SHARED}', n, 7, 'x', '${B}', now() - ((100 - n) || ' seconds')::interval from generate_series(1, 30) n`);
    expect((await claim(B, 31)).recent.map((r) => r.attempt).slice(0, 2)).toEqual([31, 30]);
    expect(lines(await db.psql("select count(*) from public.hosting_repairs"))[0]).toBe("20");
  });

  it("is for those who may change the project, and for that project's apps only", async () => {
    await expect(claim(h.USERS.v, 2)).rejects.toThrow(/permission|not|editor/i);
    await expect(claim(h.USERS.x, 2)).rejects.toThrow(/permission|not|editor/i);
    await expect(as(B, `select public.hosting_repair_claim('${SHARED}', 'padel', 2, 7, 'x')`)).rejects.toThrow(/hosting_bad_project/);
    await expect(as(B, `insert into public.hosting_repairs (project_id, shared_project_id, attempt, revision, signature, claimed_by) values ('${APP}', '${SHARED}', 2, 7, 'x', '${B}')`)).rejects.toThrow(/permission denied/);
    // Members read it (a viewer too); others see nothing.
    await claim(B, 2);
    expect(await as(h.USERS.v, "select count(*) from public.hosting_repairs")).toBe("1");
    expect(await as(h.USERS.x, "select count(*) from public.hosting_repairs")).toBe("0");
  });

  it("can be taken back, and applied again", async () => {
    await db.psql(fs.readFileSync(path.resolve("supabase/deploy/rollback-20261228100000_hosting_verification.sql"), "utf8"));
    await expect(claim(B, 2)).rejects.toThrow(/does not exist/);
    await edit(5, 60);
    await deployed(200);
    await status({ state: "failed", workspaceVersion: null, failure: { revision: 4 } });
    expect(await auto()).toBe(0);
    await db.psql(fs.readFileSync(path.resolve("supabase/migrations/20261228100000_hosting_verification.sql"), "utf8"));
    expect(await auto()).toBe(1);
    expect((await claim(B, 2)).claimed).toBe(true);
  });
});
