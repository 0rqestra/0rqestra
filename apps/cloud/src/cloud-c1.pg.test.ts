// Cloud Execution C1 (supabase/migrations/20261215100000_cloud_c1.sql) against a real PostgreSQL with every migration:
// several runs at once without promising more than the account holds, run tokens for the AI gateway, the cost of each
// run, the admin's cost overview, the worker's own role, and project storage per person.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/cloud-c1.pg.test.ts
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a" | "b" | "v" | "x", string>;
}

const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;

const lit = (v: unknown): string =>
  v === null || v === undefined ? "null" : typeof v === "number" ? String(v) : typeof v === "boolean" ? String(v)
    : Array.isArray(v) ? `array[${v.map((x) => `'${String(x).replace(/'/g, "''")}'`).join(",")}]::text[]`
    : typeof v === "object" ? `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb` : `'${String(v).replace(/'/g, "''")}'`;
const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const call = (role: string, user: string | null, aal2 = false) => async <T = unknown>(fn: string, ...args: unknown[]): Promise<T> => {
  const who = user ? `select set_config('request.jwt.claim.sub', '${user}', true);` : "";
  // Admin functions also need the second-factor level (aal2) in the token (private.require_admin()).
  const claims = user && aal2 ? `select set_config('request.jwt.claims', '{"role":"authenticated","sub":"${user}","aal":"aal2"}', true);` : "";
  const out = await db.psql(`begin; set local role ${role}; ${who} ${claims} select to_jsonb(public.${fn}(${args.map(lit).join(", ")}))::text; commit;`);
  return JSON.parse(lastLine(out)) as T;
};
const service = call("service_role", null);
const workerRole = call("cloud_worker", null);
const person = (user: string) => call("authenticated", user);
const admin = (user: string) => call("authenticated", user, true);
const one = async (sql: string) => lastLine(await db.psql(sql));
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const start = (user: string, project = "p1", budget = 300_000) =>
  person(user)<string>("cloud_run_start", project, "Build a page", budget, ["install"], null, {});
// AI the run has used: one settled request (charged) and one still held.
const spend = (user: string, run: string, charged: number, held: number) => db.psql(`
  with s as (insert into public.gateway_holds (user_id, plan, provider, model, held_micros, held_provider_micros, period_start, run_id, settled_at, outcome)
    values ('${user}', 'free', 'anthropic', 'claude-x', ${charged}, ${charged}, now(), '${run}', now(), 'ok') returning id)
  insert into public.ai_usage (hold_id, user_id, provider, model, provider_cost_micros, charged_micros, outcome) select id, '${user}', 'anthropic', 'claude-x', ${charged}, ${charged}, 'ok' from s;
  insert into public.gateway_holds (user_id, plan, provider, model, held_micros, held_provider_micros, period_start, run_id)
    values ('${user}', 'free', 'anthropic', 'claude-x', ${held}, ${held}, now(), '${run}');`);

describe.skipIf(!enabled)("cloud C1 in PostgreSQL", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_cloud_c1_test");
    ({ a: A, b: B } = h.USERS);
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.cloud_runs; delete from public.billing_testers; delete from public.sync_items; delete from public.ai_usage; delete from public.gateway_holds;
      delete from public.billing_accounts; delete from private.admins;
      update private.cloud_settings set enabled = true, runs_per_day = 10, max_attempts = 3, max_concurrent = 3;
      insert into public.billing_testers (user_id) values ('${A}'), ('${B}');
      insert into public.billing_accounts (user_id, balance_micros) values ('${A}', 1000000), ('${B}', 1000000);
      insert into public.sync_items (user_id, id, kind, body, at, rev) values ('${A}', 'p1', 'project', '{}', 1, 1), ('${A}', 'p2', 'project', '{}', 1, 1),
        ('${A}', 'p3', 'project', '{}', 1, 1), ('${A}', 'p4', 'project', '{}', 1, 1), ('${B}', 'p1', 'project', '{}', 1, 1);`);
  });

  it("runs several at once, one per project, and never promises more than the account holds", async () => {
    const r1 = await start(A, "p1", 400_000);
    expect(await fails(start(A, "p1", 100_000))).toMatch(/cloud_project_busy/);
    const r2 = await start(A, "p2", 400_000);
    // 800 000 is set aside for the two runs: 300 000 more does not fit in 1 000 000.
    expect(await fails(start(A, "p3", 300_000))).toMatch(/cloud_budget_over_balance/);
    // What a run has already used is no longer set aside (it is spent or held in the gateway's own books).
    await service("cloud_run_claim", "w1", 60);
    await spend(A, r1, 150_000, 50_000);
    expect(await one(`select private.cloud_run_ai_used('${r1}')`)).toBe("200000");
    const r3 = await start(A, "p3", 300_000);
    expect(await fails(start(A, "p4", 1))).toMatch(/cloud_busy/);
    // Another person's runs and money are their own.
    expect(await start(B, "p1", 900_000)).toMatch(/^[0-9a-f-]{36}$/);
    expect([r1, r2, r3].every((r) => /^[0-9a-f-]{36}$/.test(r))).toBe(true);
  });

  it("counts two starts at the same moment one after the other", async () => {
    await db.psql("update private.cloud_settings set max_concurrent = 5");
    const tries = await Promise.all(["p1", "p2", "p3", "p4"].map((p) => fails(start(A, p, 400_000))));
    // Only two runs of 400 000 fit in 1 000 000, however the starts are interleaved.
    expect(tries.filter((t) => t === "no error")).toHaveLength(2);
    expect(tries.filter((t) => /cloud_budget_over_balance/.test(t))).toHaveLength(2);
  });

  it("gives the worker a token for its run only, which tells the gateway whose run it is until the run ends", async () => {
    const run = await start(A, "p1", 300_000);
    expect(await fails(service("cloud_run_token", run, "w1", 600))).toMatch(/not_your_run/);
    await service("cloud_run_claim", "w1", 60);
    expect(await fails(service("cloud_run_token", run, "w2", 600))).toMatch(/not_your_run/);
    const token = await workerRole<string>("cloud_run_token", run, "w1", 600);
    expect(token).toMatch(/^orqrun_[0-9a-f]{64}$/);
    // Only a hash is kept.
    expect(await one(`select count(*) from private.cloud_run_tokens where hash = '${token}' or hash like 'orqrun%'`)).toBe("0");
    expect(await service("gateway_run_token", token)).toEqual({ user_id: A, run_id: run, cap_micros: 300_000, project_id: "p1" });
    for (const bad of ["orqrun_" + "0".repeat(64), "", "x", token + "0", token.toUpperCase()]) expect(await service("gateway_run_token", bad)).toBeNull();
    // Nobody but the gateway (service role) can look a token up; people cannot make one.
    expect(await fails(workerRole("gateway_run_token", token))).toMatch(/permission denied/);
    expect(await fails(person(A)("gateway_run_token", token))).toMatch(/permission denied/);
    expect(await fails(person(A)("cloud_run_token", run, "w1", 600))).toMatch(/permission denied/);
    // Stopped by the person: the token no longer spends.
    await person(A)("cloud_run_stop", run);
    expect(await service("gateway_run_token", token)).toBeNull();
    await db.psql(`update public.cloud_runs set stop_requested = false where id = '${run}'`);
    expect(await service("gateway_run_token", token)).not.toBeNull();
    // Expired.
    await db.psql(`update private.cloud_run_tokens set expires_at = now() - interval '1 second'`);
    expect(await service("gateway_run_token", token)).toBeNull();
    const second = await workerRole<string>("cloud_run_token", run, "w1", 99_999);
    expect(await one(`select extract(epoch from max(expires_at) - now()) <= 3600 from private.cloud_run_tokens`)).toBe("t");
    // Another worker took the abandoned run over: the old worker's token stops working.
    await db.psql(`update public.cloud_runs set lease_until = now() - interval '1 second' where id = '${run}'`);
    await service("cloud_run_claim", "w2", 60);
    expect(await service("gateway_run_token", second)).toBeNull();
    // Finished: every token of the run is gone.
    const third = await service<string>("cloud_run_token", run, "w2", 600);
    expect(await service("cloud_run_finish", run, "w2", "done", "ok", {})).toBe(true);
    expect(await service("gateway_run_token", third)).toBeNull();
    expect(await one(`select count(*) from private.cloud_run_tokens where run_id = '${run}'`)).toBe("0");
  });

  it("holds the gateway to the run's budget with what the token gives it", async () => {
    await db.psql(`update auth.users set email_confirmed_at = now() where id = '${A}'`);
    const run = await start(A, "p1", 100_000);
    await service("cloud_run_claim", "w1", 60);
    const token = await service<string>("cloud_run_token", run, "w1", 600);
    const r = await service<{ user_id: string; run_id: string; cap_micros: number; project_id: string }>("gateway_run_token", token);
    const reserve = (micros: number) => service<{ ok: boolean; reason?: string }>("gateway_reserve", r.user_id, "anthropic", "claude-x", r.project_id, micros, micros, null, null, r.run_id, r.cap_micros);
    expect(await reserve(60_000)).toMatchObject({ ok: true });
    // Only held, not spent: the run is busy, not used up (the engine waits and asks again).
    expect(await reserve(60_000)).toMatchObject({ ok: false, reason: "run_busy" });
    expect(await reserve(40_000)).toMatchObject({ ok: true });
    // Spent: what is already charged plus the new request passes the cap, and the budget is used up.
    await db.psql(`delete from public.gateway_holds where run_id = '${run}' and settled_at is null`);
    await spend(A, run, 70_000, 0);
    await db.psql(`delete from public.gateway_holds where run_id = '${run}' and settled_at is null`);
    expect(await reserve(40_000)).toMatchObject({ ok: false, reason: "run_budget" });
    expect(await reserve(30_000)).toMatchObject({ ok: true });
    // Nobody but the gateway reaches the reservation, wrapped or not.
    expect(await fails(person(A)("gateway_reserve", A, "anthropic", "claude-x", "p1", 1, 1, null, null, run, 100_000))).toMatch(/permission denied/);
    expect(await fails(db.psql(`set role service_role; select private.gateway_reserve('${A}', 'anthropic', 'claude-x', 'p1', 1, 1, null, null, '${run}', 100000);`))).toMatch(/permission denied/);
  });

  it("writes each finished run's cost, split by kind, from the gateway's books and the worker's measurements", async () => {
    const run = await start(A, "p1", 500_000);
    await service("cloud_run_claim", "w1", 60);
    await spend(A, run, 120_000, 30_000);
    const measured = { cpu_seconds: 100, memory_gb_seconds: 200, storage_gb_hours: 10, network_bytes: 2_000_000_000, wall_seconds: 300 };
    expect(await service("cloud_run_finish", run, "w1", "done", "Built it", { measured })).toBe(true);
    const cost = JSON.parse(await one(`select to_jsonb(c) - 'at' from public.cloud_run_costs c where run_id = '${run}'`)) as Record<string, unknown>;
    // Rates: cpu 2.5/s, memory 1.2/GB-s, storage 27.4/GB-h, network 10 000/GB (micro-USD).
    expect(cost).toMatchObject({ user_id: A, ai_micros: 150_000, cpu_micros: 250, memory_micros: 240, storage_micros: 274, network_micros: 20_000, total_micros: 150_000 + 250 + 240 + 274 + 20_000 });
    expect(cost.usage).toEqual(measured);
    // Measurements that are not numbers, or are negative, count as nothing.
    const other = await start(A, "p2", 100_000);
    await service("cloud_run_claim", "w1", 60);
    await service("cloud_run_finish", other, "w1", "failed", "x", { measured: { cpu_seconds: -5, memory_gb_seconds: "lots", network_bytes: 1e30 } });
    expect(await one(`select cpu_micros || ',' || memory_micros from public.cloud_run_costs where run_id = '${other}'`)).toBe("0,0");
    // A person sees their own costs, never anyone else's.
    expect(lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${A}', true); select count(*) from public.cloud_run_costs; commit;`))).toBe("2");
    expect(lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${B}', true); select count(*) from public.cloud_run_costs; commit;`))).toBe("0");
    expect(await fails(db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${A}', true); update public.cloud_run_costs set total_micros = 0; commit;`))).toMatch(/permission denied/);
  });

  it("shows admins the costs per kind and per day, and nobody else", async () => {
    const run = await start(A, "p1", 500_000);
    await service("cloud_run_claim", "w1", 60);
    await spend(A, run, 100_000, 0);
    await service("cloud_run_finish", run, "w1", "done", "ok", { measured: { cpu_seconds: 40 } });
    expect(await fails(person(B)("admin_cloud_costs", 7))).toMatch(/not_admin|42501|permission/);
    await db.psql(`insert into private.admins (user_id) values ('${B}')`);
    const o = await admin(B)<{ per_day: unknown[] }>("admin_cloud_costs", 7);
    expect(o).toMatchObject({ days: 7, runs: 1, by_status: { done: 1 }, total: { ai: 100_000, cpu: 100, total: 100_100, per_run: 100_100 } });
    expect(o.per_day).toHaveLength(1);
  });

  it("gives the worker's role the worker functions and nothing else", async () => {
    const run = await start(A, "p1", 100_000);
    expect(await workerRole<{ id: string }>("cloud_run_claim", "w1", 60)).toMatchObject({ id: run });
    expect(await workerRole("cloud_run_heartbeat", run, "w1", 60)).toEqual({ stop: false });
    expect(await fails(db.psql(`begin; set local role cloud_worker; select count(*) from public.billing_accounts; commit;`))).toMatch(/permission denied/);
    expect(await fails(db.psql(`begin; set local role cloud_worker; select count(*) from public.cloud_runs; commit;`))).toMatch(/permission denied/);
    expect(await fails(workerRole("gateway_reserve", A, "anthropic", "claude-x", null, 1, 1, null, null, null, null))).toMatch(/permission denied/);
    expect(await fails(workerRole("cloud_run_start", "p1", "x", 1, [], null, {}))).toMatch(/permission denied|not_signed_in/);
  });

  it("keeps project files per person: each reads their own, only workers write", async () => {
    await db.psql(`insert into storage.objects (bucket_id, name, owner) values ('cloud-projects', '${A}/p1/index.html', null), ('cloud-projects', '${B}/p1/index.html', null)`);
    const count = (user: string) => db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); select count(*) from storage.objects where bucket_id = 'cloud-projects'; commit;`);
    expect(lastLine(await count(A))).toBe("1");
    expect(lastLine(await count(B))).toBe("1");
    expect(await fails(db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${A}', true); insert into storage.objects (bucket_id, name) values ('cloud-projects', '${A}/p1/evil.js'); commit;`))).toMatch(/row-level security|permission denied/);
    expect(lastLine(await db.psql(`begin; set local role cloud_worker; insert into storage.objects (bucket_id, name) values ('cloud-projects', '${A}/p1/app.js'); select count(*) from storage.objects where bucket_id = 'cloud-projects'; commit;`))).toBe("3");
    // The worker's role reaches no other bucket.
    expect(lastLine(await db.psql(`begin; set local role cloud_worker; select count(*) from storage.objects where bucket_id <> 'cloud-projects'; commit;`))).toBe("0");
    expect(await one(`select public from storage.buckets where id = 'cloud-projects'`)).toBe("f");
  });
});
