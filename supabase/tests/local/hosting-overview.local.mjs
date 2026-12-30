// supabase/migrations/20261231100000_hosting_overview.sql against a real PostgreSQL with Dev's migrations applied (local only;
// the migration is for Dev) and Supabase's default privileges: who sees which hosted projects, that nothing about other
// accounts gets out, anon, the worker's capacity report, names, and the rollback. Run:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 node supabase/tests/local/hosting-overview.local.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabase, pgConfigured, PROJECTS, readOnlyWriters, rpcAs, USERS } from "./pg-harness.mjs";

if (!pgConfigured()) {
  console.log("skipped: set PG_BIN (and PG_PORT) to run against a local PostgreSQL");
  process.exit(0);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
process.env.PG_MIGRATION_ORDER ??= "dev";
let privileged = false;
// What a Supabase project grants on every new object in public, so a missing revoke shows here as it would there.
const db = await createDatabase(`orq_overview_${process.pid}`, async (_file, run) => {
  if (privileged) return;
  privileged = true;
  await run(`grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;`);
});
const { psql } = db;
let failed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`  FAIL ${name}\n       ${JSON.stringify(String(error?.message ?? error))}`);
  }
};
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
const refuses = async (fn, code) => {
  try {
    await fn();
  } catch (error) {
    if (String(error.message).includes(code)) return;
    throw new Error(`refused with ${error.message}, expected ${code}`, { cause: error });
  }
  throw new Error(`was allowed, expected ${code}`);
};

const [owner, editor, viewer, outsider] = [USERS.a, USERS.b, USERS.v, USERS.x].map((u) => rpcAs(psql, u));
const P = PROJECTS.p1;
const APP = `${P}-0123456789abcdef`;
const overview = (as) => as("hosting_overview", {});
const ids = async (as) => (await overview(as)).projects.map((p) => p.project_id).sort();
const report = (capacity, worker = "w1") => psql(`select public.hosting_capacity_report('${worker}', '${JSON.stringify(capacity)}'::jsonb)`);
const CAPACITY = {
  containers: { used: 3, max: 10, perUser: 2 },
  sites: { used: 4, max: 50, perUser: 20 },
  owners: { [USERS.a]: { containers: 1, sites: 2 }, [USERS.x]: { containers: 2, sites: 2 } },
  held: [`${USERS.a}/${APP}`, `${USERS.x}/secretgame`],
};

try {
  await psql("update private.hosting_settings set enabled = true");
  // These answer a bare id, which rpcAs cannot read as JSON.
  const ask = (user, call) => psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); select ${call}; commit;`);
  await ask(USERS.a, `public.hosting_request_shared('${P}', '${APP}', 'deploy', '{"root":"web"}'::jsonb)`);
  await ask(USERS.a, `public.hosting_request('mine', 'deploy')`);
  await ask(USERS.x, `public.hosting_request('secretgame', 'deploy')`);
  await outsider("hosting_set_name", { p_project: "secretgame", p_name: "Top secret" });

  await check("without a report there is no capacity and nothing is confirmed", async () => {
    const o = await overview(owner);
    assert(o.capacity === null && o.projects.every((p) => p.confirmed === null), JSON.stringify(o));
  });

  await check("a report is checked, and only the workers may make one", async () => {
    for (const bad of [{}, { ...CAPACITY, held: ["x"] }, { ...CAPACITY, owners: { nobody: { containers: 1, sites: 1 } } }, { ...CAPACITY, sites: { used: -1, max: 1, perUser: 1 } }, { ...CAPACITY, containers: { used: 1.5, max: 1, perUser: 1 } }]) {
      await refuses(() => report(bad), "hosting_bad_capacity");
    }
    await refuses(() => owner("hosting_capacity_report", { p_worker: "w1", p_capacity: CAPACITY }), "permission denied");
    await refuses(() => psql(`begin; set local role authenticated; select * from private.hosting_capacity; commit;`), "permission denied");
    await report(CAPACITY);
  });

  await check("anon reaches nothing", async () => {
    const anon = (sql) => psql(`begin; set local role anon; ${sql}; commit;`);
    for (const sql of [
      "select public.hosting_overview()",
      "select public.hosting_set_name('mine', 'x')",
      `select public.hosting_capacity_report('w1', '${JSON.stringify(CAPACITY)}'::jsonb)`,
      "select * from private.hosting_capacity",
    ]) await refuses(() => anon(sql), "permission denied");
  });

  await check("the hosting_worker role reports capacity under its own name only, not after revocation, and reads nothing", async () => {
    const WORKER = "00000000-0000-4000-8000-0000000000ff";
    await psql(`insert into auth.users (id, email) values ('${WORKER}', 'worker@example.test')`);
    await psql(`select public.admin_hosting_worker_register('dev-1', '${WORKER}', 1)`);
    const claims = JSON.stringify({ sub: WORKER, role: "hosting_worker", worker_id: "dev-1" });
    const as = (sql, c = claims) => psql(`begin; set local role hosting_worker; select set_config('request.jwt.claims', '${c}', true); ${sql}; commit;`);
    const say = (name) => `select public.hosting_capacity_report('${name}', '${JSON.stringify(CAPACITY)}'::jsonb)`;
    await as(say("dev-1"));
    await refuses(() => as(say("w1")), "worker_not_allowed");
    await refuses(() => as(say("dev-1"), ""), "worker_not_allowed");
    for (const sql of ["select public.hosting_overview()", "select public.hosting_set_name('mine', 'x')", "select * from private.hosting_capacity", "select * from public.hosted_projects"]) {
      await refuses(() => as(sql), "permission denied");
    }
    await psql("select public.admin_hosting_worker_revoke('dev-1')");
    await refuses(() => as(say("dev-1")), "worker_not_allowed");
    await psql("delete from private.hosting_capacity where worker = 'dev-1'");
  });

  await check("each person sees their own and their shared projects, and no one else's", async () => {
    assert(JSON.stringify(await ids(owner)) === JSON.stringify([APP, "mine"].sort()), "owner");
    for (const as of [editor, viewer]) assert(JSON.stringify(await ids(as)) === JSON.stringify([APP]), "member");
    assert(JSON.stringify(await ids(outsider)) === JSON.stringify(["secretgame"]), "outsider");
  });

  await check("nothing of another account gets out", async () => {
    for (const as of [owner, editor, viewer]) {
      const said = JSON.stringify(await overview(as));
      for (const secret of [USERS.x, "secretgame", "Top secret", "owners", "held"]) assert(!said.includes(secret), `${secret} in ${said}`);
    }
    const said = JSON.stringify(await overview(outsider));
    for (const secret of [USERS.a, APP, '"project_id":"mine"', "Shared app", P]) assert(!said.includes(secret), `${secret} in ${said}`);
  });

  await check("the totals are everybody's, mine is the caller's own", async () => {
    const [a, v] = [await overview(owner), await overview(viewer)];
    assert(a.capacity.containers.used === 3 && a.capacity.containers.mine === 1 && a.capacity.sites.mine === 2 && a.capacity.sites.perUser === 20, JSON.stringify(a.capacity));
    assert(v.capacity.containers.mine === 0 && v.capacity.sites.mine === 0, JSON.stringify(v.capacity));
  });

  await check("a shared app has its node, folder, name, request and who may control it", async () => {
    const row = async (as) => (await overview(as)).projects.find((p) => p.project_id === APP);
    const [a, b, v] = [await row(owner), await row(editor), await row(viewer)];
    assert(a.shared_project_id === P && a.shared_key === "0123456789abcdef" && a.app === "web" && a.name === "Shared app" && a.confirmed === true, JSON.stringify(a));
    assert(a.request.action === "deploy" && a.request.mine === true && b.request.mine === false, JSON.stringify(b.request));
    assert(a.can_control === true && b.can_control === true && v.can_control === false, "control");
    assert((await overview(owner)).projects.find((p) => p.project_id === "mine").confirmed === false, "not held");
  });

  await check("the owner or an editor names a project; a viewer and an outsider do not", async () => {
    await refuses(() => viewer("hosting_set_name", { p_project: APP, p_name: "No", p_shared: P }), "view this project");
    await refuses(() => outsider("hosting_set_name", { p_project: APP, p_name: "No", p_shared: P }), "not_project_member");
    assert((await outsider("hosting_set_name", { p_project: "mine", p_name: "No" })) === false, "another's");
    await refuses(() => owner("hosting_set_name", { p_project: "mine", p_name: "x".repeat(81) }), "hosting_bad_name");
    assert((await editor("hosting_set_name", { p_project: APP, p_name: "  Game ", p_shared: P })) === true, "editor");
    assert((await overview(viewer)).projects[0].name === "Game", "not named");
  });

  await check("a first owner who became a viewer still sees the shared project, but does not control it", async () => {
    const role = (r) => psql(`update public.team_members set role = '${r}' where user_id = '${USERS.a}'`);
    await role("viewer");
    try {
      const row = (await overview(owner)).projects.find((p) => p.project_id === APP);
      assert(row && row.can_control === false, JSON.stringify(row ?? "not listed"));
    } finally {
      await role("owner");
    }
  });

  await check("someone who was shut out or removed sees the shared project no longer", async () => {
    await psql(`insert into public.project_workspace_revocations (project_id, user_id, revoked_by) values ('${P}', '${USERS.b}', '${USERS.a}')`);
    assert((await ids(editor)).length === 0, "revoked");
    await psql(`delete from public.team_members where user_id = '${USERS.v}'`);
    assert((await ids(viewer)).length === 0, "removed");
  });

  await check("the same report again keeps updated_at, usage alone too; a new state or address moves it; a gone project stays gone", async () => {
    const send = (status, url = "null", project = "mine") => psql(`select public.hosting_report('${USERS.a}', '${project}', '${JSON.stringify(status)}'::jsonb, ${url})`);
    const at = () => psql(`select updated_at::text || '|' || coalesce(status -> 'usage' ->> 'cpuPercent', '') from public.hosting_status where project_id = 'mine'`);
    const age = () => psql(`update public.hosting_status set updated_at = '2026-01-01T00:00:00Z' where project_id = 'mine'`);
    const old = async () => (await at()).startsWith("2026-01-01");
    await send({ state: "running", usage: { cpuPercent: 1 } });
    await age();
    await send({ state: "running", usage: { cpuPercent: 1 } });
    assert(await old(), "moved by the same report");
    await send({ state: "running", usage: { cpuPercent: 9 } });
    assert((await old()) && (await at()).endsWith("|9"), `usage: ${await at()}`);
    await send({ state: "stopped" });
    assert(!(await old()), "a new state did not move it");
    await age();
    await send({ state: "stopped" }, "'https://mine.sites.test/'");
    assert(!(await old()), "a new address did not move it");
    await send({ state: "running" }, "null", "never-hosted");
    assert((await psql(`select count(*) from public.hosting_status where project_id = 'never-hosted'`)) === "0", "made a status for no project");
  });

  await check("the API runs no writing function read-only", async () => {
    const writers = await readOnlyWriters(psql);
    assert(writers.length === 0, writers.join(", "));
  });

  await check("the rollback works twice, and the migration applies again", async () => {
    const down = fs.readFileSync(path.join(root, "supabase/deploy/rollback-20261231100000_hosting_overview.sql"), "utf8");
    await psql(down);
    await psql(down);
    await refuses(() => overview(owner), "does not exist");
    await psql(fs.readFileSync(path.join(root, "supabase/migrations/20261231100000_hosting_overview.sql"), "utf8"));
    assert((await ids(owner)).length === 2, "again");
  });
} finally {
  await db.drop();
}
process.exit(failed ? 1 : 0);
