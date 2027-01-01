// Which projects a hosting worker has served, as the database decides it (hosting_secrets_for_project, hosting_log_put). A deploy whose version runs
// although it failed its checks is finished as failed, and the worker must still be able to start that version again (a wake, a crash restart).
// The second part runs against a real PostgreSQL with every migration:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/hosting/served-gate.test.ts
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const migrations = path.resolve("supabase/migrations");
const inOrder = fs.readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort().map((f) => fs.readFileSync(path.join(migrations, f), "utf8"));

// The definition a database ends up with: the last one in the migrations.
const latest = (name: string): string =>
  inOrder.flatMap((sql) => sql.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\nend \\$\\$;`, "g")) ?? []).at(-1) ?? "";

describe("what a hosting worker has served", () => {
  it.each(["hosting_secrets_for_project", "hosting_log_put"])("%s counts a request of this worker's also when it ended as failed", (name) => {
    expect(latest(name)).toMatch(/r\.worker = p_worker and r\.status in \('running', 'done', 'failed'\)/);
  });
});

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a", string>;
  standInVault(psql: Psql): Promise<string>;
}

describe.skipIf(!process.env.PG_BIN)("what a hosting worker has served, in PostgreSQL", () => {
  let db: Awaited<ReturnType<Harness["createDatabase"]>>;
  let A: string;
  const service = async (sql: string) => (await db.psql(`begin; set local role service_role; ${sql}; commit;`)).split(/\r?\n/).filter(Boolean).pop() ?? "";
  const secrets = (worker: string) => service(`select public.hosting_secrets_for_project('${worker}', '${A}', 'padel')::text`);

  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_hosting_served_test");
    A = h.USERS.a;
    await h.standInVault(db.psql);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });

  it("gives a worker the values and takes its log after its deploy ended as failed, and still nobody else", async () => {
    // A request made through hosting_request always has its project row, which the log refers to.
    await db.psql(`insert into public.hosted_projects (owner_id, project_id) values ('${A}', 'padel')`);
    await db.psql(`insert into public.hosting_requests (owner_id, project_id, action) values ('${A}', 'padel', 'deploy')`);
    // Asked for, but no worker has taken it.
    await expect(secrets("w1")).rejects.toThrow(/hosting_no_such_project/);
    await db.psql("update public.hosting_requests set status = 'failed', worker = 'w1', finished_at = now()");
    expect(JSON.parse(await secrets("w1"))).toEqual({ runtime: {} });
    await service(`select public.hosting_log_put('w1', '${A}', 'padel', 'runtime', 0, null, '["listening"]'::jsonb)`);
    await expect(secrets("w2")).rejects.toThrow(/hosting_no_such_project/);
  });
});
