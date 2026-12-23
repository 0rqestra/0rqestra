// Build logs and runtime logs for hosted projects (supabase/migrations/20261222130000_hosting_logs.sql) against a real PostgreSQL with every migration:
// who may read (the owner and the editors of the project, never viewers, outsiders or another project's members), who may write (only a worker that has
// served the project), what is cut (lines, length, bytes, control characters) and what is kept (five builds, fourteen days).
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/hosting-logs.pg.test.ts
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
let V: string;
let X: string;
const TEAM = "70000000-0000-4000-8000-000000000001";
const TEAM2 = "70000000-0000-4000-8000-000000000003";
const S = "70000000-0000-4000-8000-000000000002";
const S2 = "70000000-0000-4000-8000-000000000004";
const HOSTED = `${S}-0123456789abcdef`;
const HOSTED2 = `${S2}-0123456789abcdef`;

const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const q = (v: unknown): string => (v === null || v === undefined ? "null" : typeof v === "boolean" || typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const asUser = async (user: string, sql: string) => lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
let owner = "";
const put = (kind: "build" | "runtime", attempt: number, ok: boolean | null, lines: unknown[], project = HOSTED, worker = "w1") =>
  db.psql(`begin; set local role service_role; select public.hosting_log_put(${q(worker)}, '${owner}', ${q(project)}, ${q(kind)}, ${attempt}, ${q(ok)}, ${q(JSON.stringify(lines))}::jsonb); commit;`);
const read = (user: string, project = HOSTED) => asUser(user, `select coalesce(string_agg(kind || ':' || attempt || ':' || coalesce(ok::text, '-') || ':' || jsonb_array_length(lines), ','  order by kind, attempt), '-') from public.hosting_logs where project_id = ${q(project)}`);

describe.skipIf(!enabled)("hosting logs, in PostgreSQL", () => {
  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_hosting_logs_test");
    ({ a: A, b: B, v: V, x: X } = h.USERS);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.hosting_logs; delete from public.hosting_secrets; delete from public.hosting_requests; delete from public.hosting_audit; delete from public.hosted_projects;
      delete from public.shared_projects; delete from public.teams where id in ('${TEAM}', '${TEAM2}');
      update private.hosting_settings set enabled = true, max_pending = 5;
      insert into public.teams (id, name, owner_id) values ('${TEAM}', 'Team', '${A}'), ('${TEAM2}', 'Other', '${X}');
      insert into public.team_members (team_id, user_id, role, email) values ('${TEAM}', '${A}', 'owner', 'a@x.test'), ('${TEAM}', '${B}', 'member', 'b@x.test'), ('${TEAM}', '${V}', 'viewer', 'v@x.test'), ('${TEAM2}', '${X}', 'owner', 'x@x.test') on conflict do nothing;
      insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${S}', '${TEAM}', 'Padel', 'acme', 'padel', '${A}'), ('${S2}', '${TEAM2}', 'Other', 'acme', 'other', '${X}');`);
    // B deploys the shared project, and X deploys another team's; worker w1 takes both.
    await asUser(B, `select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy')`);
    await db.psql("begin; set local role service_role; select public.hosting_claim('w1', 60); commit;");
    await asUser(X, `select public.hosting_request_shared('${S2}', '${HOSTED2}', 'deploy')`);
    await db.psql("begin; set local role service_role; select public.hosting_claim('w1', 60); commit;");
    owner = lastLine(await db.psql(`select owner_id from public.hosted_projects where project_id = '${HOSTED}'`));
  });

  it("keeps a build and the runtime apart, each with its own lines, and replaces the runtime as it prints", async () => {
    await put("build", 1, true, ["$ npm ci", "added 3 packages"]);
    await put("runtime", 0, null, ["listening"]);
    expect(await read(B)).toBe("build:1:true:2,runtime:0:-:1");
    await put("runtime", 0, null, ["listening", "GET / 200"]);
    expect(await read(B)).toBe("build:1:true:2,runtime:0:-:2");
    expect(lastLine(await db.psql("select count(*) from public.hosting_logs"))).toBe("2");
  });

  it("shows logs to the owner and the editors of the project only: not a viewer, not an outsider, and not another project's members", async () => {
    await put("build", 1, false, ["boom"]);
    await put("build", 1, true, ["theirs"], HOSTED2).catch(() => undefined);
    expect(await read(A)).toBe("build:1:false:1");
    expect(await read(B)).toBe("build:1:false:1");
    expect(await read(V)).toBe("-");
    expect(await read(X)).toBe("-");
    // X's own project's log is X's, and nobody on the first team sees it.
    await db.psql(`begin; set local role service_role; select public.hosting_log_put('w1', '${lastLine(await db.psql(`select owner_id from public.hosted_projects where project_id = '${HOSTED2}'`))}', '${HOSTED2}', 'build', 1, true, '["theirs"]'::jsonb); commit;`);
    expect(await read(X, HOSTED2)).toBe("build:1:true:1");
    expect(await read(A, HOSTED2)).toBe("-");
    expect(await read(B, HOSTED2)).toBe("-");
  });

  it("is written only by a worker that has served the project, and by no person or the public", async () => {
    expect(await fails(put("build", 1, true, ["x"], HOSTED, "w2"))).toMatch(/hosting_no_such_project/);
    expect(await fails(put("build", 1, true, ["x"], `${S}-fedcba9876543210`))).toMatch(/hosting_no_such_project/);
    for (const role of ["anon", "authenticated"]) {
      expect(await fails(db.psql(`begin; set local role ${role}; select public.hosting_log_put('w1', '${owner}', '${HOSTED}', 'build', 1, true, '["x"]'::jsonb); commit;`)), role).toMatch(/permission denied/);
    }
    for (const sql of [`insert into public.hosting_logs (owner_id, project_id, kind, attempt) values ('${owner}', '${HOSTED}', 'build', 9)`, "update public.hosting_logs set lines = '[]'", "delete from public.hosting_logs"]) {
      expect(await fails(asUser(B, sql)), sql).toMatch(/permission denied/);
    }
  });

  it("refuses a log that is not one", async () => {
    expect(await fails(put("runtime", 3, null, ["x"]))).toMatch(/hosting_bad_log/);
    expect(await fails(put("build", 0, true, ["x"]))).toMatch(/hosting_bad_log/);
    expect(await fails(db.psql(`begin; set local role service_role; select public.hosting_log_put('w1', '${owner}', '${HOSTED}', 'other', 1, true, '[]'::jsonb); commit;`))).toMatch(/hosting_bad_log/);
    expect(await fails(db.psql(`begin; set local role service_role; select public.hosting_log_put('w1', '${owner}', '${HOSTED}', 'build', 1, true, '{"a":1}'::jsonb); commit;`))).toMatch(/hosting_bad_log/);
  });

  it("cuts what is too much: 200 lines (the last ones), 400 characters a line, 24 000 bytes (the oldest go), and control characters", async () => {
    await put("build", 1, true, Array.from({ length: 300 }, (_, i) => `line ${i}`));
    expect(await read(B)).toBe("build:1:true:200");
    expect(await asUser(B, "select lines ->> 0 from public.hosting_logs where kind = 'build'")).toBe("line 100");
    await put("build", 2, true, ["x".repeat(900)]);
    expect(await asUser(B, "select length(lines ->> 0) from public.hosting_logs where attempt = 2")).toBe("400");
    await put("build", 3, true, Array.from({ length: 200 }, (_, i) => `${i}:${"y".repeat(390)}`));
    expect(Number(await asUser(B, "select octet_length(lines::text) from public.hosting_logs where attempt = 3"))).toBeLessThanOrEqual(24000);
    expect(await asUser(B, "select lines ->> -1 from public.hosting_logs where attempt = 3")).toMatch(/^199:/);
    await put("runtime", 0, null, ["ok\u0007bell", "esc\u001b[31mred", 5, null, "tab\tx"]);
    expect(await asUser(B, "select lines::text from public.hosting_logs where kind = 'runtime'")).toBe('["okbell", "esc[31mred", "tabx"]');
  });

  it("keeps the last five builds and nothing older than fourteen days", async () => {
    for (let i = 1; i <= 7; i += 1) await put("build", i, i % 2 === 0, [`build ${i}`]);
    expect(await read(B)).toBe("build:3:-:1".replace("-", "false") + ",build:4:true:1,build:5:false:1,build:6:true:1,build:7:false:1");
    await db.psql("update public.hosting_logs set updated_at = now() - interval '15 days' where attempt = 3");
    await put("build", 8, true, ["build 8"]);
    expect(await read(B)).toBe("build:4:true:1,build:5:false:1,build:6:true:1,build:7:false:1,build:8:true:1");
  });

  it("goes with the hosted project, and can be taken out again", async () => {
    await put("build", 1, true, ["x"]);
    await db.psql(`delete from public.hosted_projects where project_id = '${HOSTED}'`);
    expect(lastLine(await db.psql(`select count(*) from public.hosting_logs where project_id = '${HOSTED}'`))).toBe("0");
    const fs = await import("node:fs");
    await db.psql(fs.readFileSync(path.resolve("supabase/deploy/rollback-20261222130000_hosting_logs.sql"), "utf8"));
    expect(lastLine(await db.psql("select to_regclass('public.hosting_logs') is null"))).toBe("t");
    await db.psql(fs.readFileSync(path.resolve("supabase/migrations/20261222130000_hosting_logs.sql"), "utf8"));
    expect(lastLine(await db.psql("select to_regclass('public.hosting_logs') is not null"))).toBe("t");
  });
});
