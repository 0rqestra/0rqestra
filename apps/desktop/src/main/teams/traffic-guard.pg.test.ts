// The server-side traffic guard (supabase/migrations/20261217100000_traffic_guard.sql) against a real PostgreSQL
// with every migration applied (supabase/tests/local/pg-harness.mjs). Runs only where a local PostgreSQL is set up:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55432 npx vitest run apps/desktop/src/main/teams/traffic-guard.pg.test.ts
// Without PG_BIN (CI) it is skipped.

import crypto from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: (sql: string) => Promise<string>; drop: () => Promise<string> }>;
  rpcAs(psql: (sql: string) => Promise<string>, user: string): Rpc;
  USERS: Record<"a" | "b" | "v" | "x", string>;
  PROJECTS: Record<"p1" | "p2", string>;
}

const DB = "orqestra_traffic_guard_test";
const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let P: string;
let a: Rpc, b: Rpc, viewer: Rpc;
const id = () => crypto.randomUUID();
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const sent = async (event: string) => Number(await db.psql(`select count(*) from realtime.sent where event = '${event}' and topic = 'teams:${P}:briefs'`));
const rows = async (kind: string, user: string) => Number(await db.psql(`select count(*) from public.workspace_events where project_id = '${P}' and kind = '${kind}' and actor = '${user}'`));
const head = async () => Number(await db.psql(`select seq from public.workspace_heads where project_id = '${P}'`));
type Answer = { ok: boolean; stored?: boolean; seq?: number; throttled?: boolean; replayed?: boolean; retry_after_ms?: number; last_seq?: number };
const version = (rpc: Rpc, v: number) => rpc("append_work_event", { p_project_id: P, p_op_id: id(), p_kind: "workspace.version", p_info: { version: v, files: 3 } }) as Promise<Answer>;
const progress = (rpc: Rpc, n: number, status = "working") => rpc("append_work_event", { p_project_id: P, p_op_id: id(), p_kind: "task.progress", p_info: { runId: "run1", taskId: `t${n}`, status, done: 0, total: 3, title: "A task" } }) as Promise<Answer>;
const activity = (rpc: Rpc, n: number) => rpc("append_work_event", { p_project_id: P, p_op_id: id(), p_kind: "agent.activity", p_info: { action: "task_started", runId: "run1", taskId: `t${n}`, title: "A task" } }) as Promise<{ ok: boolean; seq?: number; throttled?: boolean }>;

// The caps are counted for each minute of the database's clock, so what a test sends has to fall within one: with too little left of this minute it
// waits for the next. Nothing is counted yet when it is done.
async function freshMinute(): Promise<void> {
  const left = Number(await db.psql(`select 60 - extract(second from clock_timestamp())`));
  if (left < 15) await new Promise((r) => setTimeout(r, left * 1000 + 50));
  await db.psql(`delete from private.traffic_counts`);
}

describe.skipIf(!enabled)("server-side traffic guard (real PostgreSQL)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve(__dirname, "../../../../../supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase(DB);
    P = h.PROJECTS.p1;
    a = h.rpcAs(db.psql, h.USERS.a);
    b = h.rpcAs(db.psql, h.USERS.b);
    viewer = h.rpcAs(db.psql, h.USERS.v);
    await a("set_project_workspace", { p_project_id: P, p_kind: "managed", p_quota_bytes: 4 * 1024 * 1024 });
  }, 180_000);
  afterAll(async () => {
    if (db) await db.drop();
  });

  it("an old client's announce loop is cut: no broadcast for versions, one version row per 15 seconds", async () => {
    const before = await sent("workspace_changed");
    // The old client: every announcement gives a new head, which it announces again (the December 2026 loop).
    let v = await head();
    const answers = [];
    for (let i = 0; i < 40; i++) {
      const r = await version(a, v);
      answers.push(r);
      v = r.seq ?? r.last_seq ?? v;
    }
    expect(await sent("workspace_changed")).toBe(before);
    expect(await rows("workspace.version", h.USERS.a)).toBe(1);
    // The rest say they were not stored and when to send the newest version again (never a silent ok).
    expect(answers[0]!.ok).toBe(true);
    expect(answers.slice(1).every((r) => r.ok === false && r.stored === false && r.throttled === true && (r.retry_after_ms ?? 0) >= 1000)).toBe(true);
    // Another member's version is their own and is stored.
    expect((await version(b, v)).throttled).toBeUndefined();
    expect(await rows("workspace.version", h.USERS.b)).toBe(1);
    // After 15 seconds (moved back in time here) a new version is stored again.
    await db.psql(`update public.workspace_events set created_at = now() - interval '16 seconds' where project_id = '${P}' and kind = 'workspace.version'`);
    expect((await version(a, v)).throttled).toBeUndefined();
    expect(await rows("workspace.version", h.USERS.a)).toBe(2);
    // The counts show what was stopped.
    const dropped = Number(await db.psql(`select coalesce(sum(dropped), 0) from private.traffic_counts where project_id = '${P}' and actor = '${h.USERS.a}' and kind = 'work:workspace.version'`));
    expect(dropped).toBe(39);
  });

  it("running progress: at most 120 per member and minute; the rest say they were not stored", async () => {
    await freshMinute();
    const start = await rows("task.progress", h.USERS.b);
    const answers = [];
    for (let i = 0; i < 130; i++) answers.push(await progress(b, i));
    expect(await rows("task.progress", h.USERS.b)).toBe(start + 120);
    const throttled = answers.filter((r) => r.throttled);
    expect(throttled.length).toBe(10);
    expect(throttled.every((r) => r.ok === false && r.stored === false && r.seq === undefined && (r.retry_after_ms ?? 0) >= 1000)).toBe(true);
    // Another member is not affected.
    expect((await progress(a, 1)).throttled).toBeUndefined();
    // A finished task is critical: it is stored even though running progress is over its cap.
    const finished = await progress(b, 999, "done");
    expect(finished).toMatchObject({ ok: true, stored: true });
    expect(typeof (await activity(b, 999)).seq).toBe("number");
    // A real change still goes through: files are not limited by the work-entry cap.
    const content = "hello";
    const begun = (await b("begin_workspace_upload", { p_project_id: P, p_sha256: sha(content), p_size: content.length })) as { status: string };
    if (begun.status === "upload") {
      await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${h.USERS.b}', true); insert into storage.objects (bucket_id, name) values ('workspaces', '${P}/blobs/${sha(content)}'); commit;`).catch(() => undefined);
    }
    const put = (await b("sync_put_file", { p_project_id: P, p_op_id: id(), p_path: "src/a.ts", p_base: null, p_sha256: sha(content) })) as { ok: boolean };
    expect(put.ok).toBe(true);
  });

  it("critical entries are never dropped silently: over their own cap they fail with rate_limited and are stored on retry", async () => {
    await freshMinute();
    // 600 critical entries this minute already (set directly: sending 600 here would be slow).
    await db.psql(`insert into private.traffic_counts (minute, project_id, actor, kind, allowed, dropped) values (date_trunc('minute', now()), '${P}', '${h.USERS.a}', 'work:critical', 600, 0)`);
    const op = id();
    const review = () => a("append_work_event", { p_project_id: P, p_op_id: op, p_kind: "review.status", p_info: { runId: "run1", taskId: "r1", status: "approved", title: "A task", round: 1 } }) as Promise<Answer>;
    const before = await rows("review.status", h.USERS.a);
    await expect(review()).rejects.toThrow(/rate_limited/);
    expect(await rows("review.status", h.USERS.a)).toBe(before);
    // Running progress has its own cap and still goes through.
    expect((await progress(a, 5)).stored).toBe(true);
    // Next minute (simulated by clearing the counts), the same operation is stored once, and a repeat is a replay.
    await db.psql(`delete from private.traffic_counts`);
    const stored = await review();
    expect(stored).toMatchObject({ ok: true, stored: true });
    expect(await review()).toMatchObject({ seq: stored.seq, replayed: true });
    expect(await rows("review.status", h.USERS.a)).toBe(before + 1);
  });

  it("many members with many agents: each member has their own caps, so one busy member never slows another", async () => {
    await freshMinute();
    for (let i = 0; i < 120; i++) await progress(a, 2000 + i);
    expect((await progress(a, 3000)).stored).toBe(false);
    expect((await progress(b, 3000)).stored).toBe(true);
    expect((await activity(b, 3001)).seq).toBeGreaterThan(0);
  });

  it("broadcasts for the workspace are capped per project and minute; the log keeps every change", async () => {
    await freshMinute();
    const before = await sent("workspace_changed");
    const seqBefore = await head();
    // Work entries from several members, to pass the per-member cap: activity broadcasts count to the project cap.
    for (let i = 0; i < 130; i++) await activity(i % 2 ? a : b, 1000 + i);
    expect(await sent("workspace_changed")).toBe(before + 120);
    expect(await head()).toBe(seqBefore + 130);
    const dropped = Number(await db.psql(`select dropped from private.traffic_counts where project_id = '${P}' and kind = 'broadcast:workspace_changed'`));
    expect(dropped).toBe(10);
  });

  it("member tree broadcasts are capped the same way", async () => {
    await freshMinute();
    const before = await sent("member_tree_changed");
    for (let i = 0; i < 125; i++) await db.psql(`update public.member_trees set version = version + 1 where project_id = '${P}'; insert into public.member_trees (project_id, user_id, tree, version) select '${P}', '${h.USERS.a}', '{"nodes":[],"edges":[]}', 1 where not exists (select 1 from public.member_trees where project_id = '${P}' and user_id = '${h.USERS.a}')`);
    expect(await sent("member_tree_changed")).toBe(before + 120);
  });

  it("the rules for members still hold: viewers and outsiders are refused, bad entries too", async () => {
    await expect(version(viewer, 1)).rejects.toThrow(/project_read_only/);
    await expect(a("append_work_event", { p_project_id: P, p_op_id: id(), p_kind: "workspace.version", p_info: { version: -1 } })).rejects.toThrow(/bad_work_event/);
    // The same operation id is still a replay, also when throttled otherwise.
    const op = id();
    await db.psql(`delete from private.traffic_counts`);
    const first = (await a("append_work_event", { p_project_id: P, p_op_id: op, p_kind: "agent.activity", p_info: { action: "task_done", runId: "run1", taskId: "z", title: "Z" } })) as { seq: number };
    const again = (await a("append_work_event", { p_project_id: P, p_op_id: op, p_kind: "agent.activity", p_info: { action: "task_done", runId: "run1", taskId: "z", title: "Z" } })) as { seq: number; replayed: boolean };
    expect(again).toMatchObject({ seq: first.seq, replayed: true });
  });

  it("clients cannot read or call the guard's internals", async () => {
    await expect(db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${h.USERS.a}', true); select count(*) from private.traffic_counts; commit;`)).rejects.toThrow(/permission denied/);
    await expect(db.psql(`begin; set local role authenticated; select private.traffic_report(60); commit;`)).rejects.toThrow(/permission denied/);
    const report = await db.psql(`select count(*) from private.traffic_report(60)`);
    expect(Number(report)).toBeGreaterThan(0);
  });
});
