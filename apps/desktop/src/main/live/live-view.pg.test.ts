// The live view's database rules (supabase/proposed/…_live_view.sql, NOT applied to any Supabase project), run
// against a real PostgreSQL with every migration applied and the proposal on top (supabase/tests/local/pg-harness.mjs):
//   $env:PG_BIN="C:\Program Files\PostgreSQL\18\bin"; $env:PG_PORT="55433"; npx vitest run apps/desktop/src/main/live/live-view.pg.test.ts
// Without PG_BIN (CI) it is skipped.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: (sql: string, db?: string) => Promise<string>; drop: () => Promise<string> }>;
  rpcAs(psql: (sql: string) => Promise<string>, user: string): Rpc;
  USERS: Record<"a" | "b" | "v" | "x", string>;
  PROJECTS: Record<"p1" | "p2", string>;
}
const enabled = Boolean(process.env.PG_BIN);
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let P: string;
const rpc = (who: "a" | "b" | "v" | "x"): Rpc => h.rpcAs(db.psql, h.USERS[who]);
const fails = async (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const q = async (sql: string) => (await db.psql(sql)).trim();

describe.skipIf(!enabled)("live view: the database rules (real PostgreSQL)", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve(__dirname, "../../../../../supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_live_view_test");
    await db.psql(fs.readFileSync(path.resolve(__dirname, "../../../../../supabase/proposed/20261216100000_live_view.sql"), "utf8"));
    P = h.PROJECTS.p1;
    // The workspace admin table is read by the builder check; the editor b is NOT an admin here.
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });

  it("only a builder (owner or workspace admin) changes the mode; the default is off", async () => {
    expect(await q(`select live_mode from public.shared_projects where id = '${P}'`)).toBe("off");
    expect(await fails(rpc("b")("set_live_mode", { p_project_id: P, p_mode: "watch" }))).toMatch(/not_live_builder/);
    expect(await fails(rpc("v")("set_live_mode", { p_project_id: P, p_mode: "watch" }))).toMatch(/not_live_builder/);
    expect(await fails(rpc("a")("set_live_mode", { p_project_id: P, p_mode: "loud" }))).toMatch(/bad_live_mode/);
    // While it is off, comments work and ideas do not.
    expect((await rpc("b")("add_live_note", { p_project_id: P, p_kind: "comment", p_path: "src/a.js", p_line: 3, p_sha: null, p_body: "hello" })) as { status: string }).toMatchObject({ status: "noted" });
    expect(await fails(rpc("b")("add_live_note", { p_project_id: P, p_kind: "idea", p_path: null, p_line: null, p_sha: null, p_body: "x" }))).toMatch(/live_view_off/);
    await rpc("a")("set_live_mode", { p_project_id: P, p_mode: "watch" });
    await db.psql(`insert into public.project_workspace_admins (project_id, user_id, granted_by) values ('${P}', '${h.USERS.b}', '${h.USERS.a}')`);
    expect(await rpc("b")("set_live_mode", { p_project_id: P, p_mode: "watch" })).toMatchObject({ ok: true, mode: "watch" });
    await db.psql(`delete from public.project_workspace_admins where project_id = '${P}'`);
  });

  it("Watch only: ideas and edits are only noted; a viewer may comment and nothing else; an outsider nothing", async () => {
    const idea = (await rpc("b")("add_live_note", { p_project_id: P, p_kind: "idea", p_path: "src/a.js", p_line: null, p_sha: null, p_body: "dark mode" })) as { status: string };
    expect(idea.status).toBe("noted");
    expect((await rpc("b")("add_live_note", { p_project_id: P, p_kind: "edit", p_path: "src/a.js", p_line: null, p_sha: "a".repeat(64), p_body: "e", p_edit_text: "new text" })) as { status: string }).toMatchObject({ status: "noted" });
    expect((await rpc("v")("add_live_note", { p_project_id: P, p_kind: "comment", p_path: null, p_line: null, p_sha: null, p_body: "nice" })) as { status: string }).toMatchObject({ status: "noted" });
    expect(await fails(rpc("v")("add_live_note", { p_project_id: P, p_kind: "idea", p_path: null, p_line: null, p_sha: null, p_body: "x" }))).toMatch(/project_read_only/);
    expect(await fails(rpc("x")("add_live_note", { p_project_id: P, p_kind: "comment", p_path: null, p_line: null, p_sha: null, p_body: "x" }))).toMatch(/not_project_member/);
    // Secret-looking paths cannot be pointed at.
    expect(await fails(rpc("b")("add_live_note", { p_project_id: P, p_kind: "comment", p_path: ".env", p_line: 1, p_sha: null, p_body: "x" }))).toMatch(/violates check|live_notes_path/);
  });

  it("Collaborate: ideas wait; the builder decides, forward only, with the version seen; a held file cannot be merged", async () => {
    await rpc("a")("set_live_mode", { p_project_id: P, p_mode: "collaborate" });
    const a = (await rpc("b")("add_live_note", { p_project_id: P, p_kind: "idea", p_path: "server/index.js", p_line: null, p_sha: null, p_body: "rate limit" })) as { id: string; status: string };
    expect(a.status).toBe("waiting");
    expect(await fails(rpc("b")("decide_live_note", { p_note_id: a.id, p_version: 1, p_status: "merged" }))).toMatch(/not_live_builder/);
    // A reservation by the builder's run holds the file: the database itself refuses "merged".
    await db.psql(`insert into public.task_reservations (project_id, reserved_by, task_key, summary, paths, status, reserved_by_name, run_id, lease_token) values ('${P}', '${h.USERS.a}', 't1', 'Build login', array['server/'], 'active', 'edwin', 'run1', gen_random_uuid())`);
    expect(await rpc("a")("decide_live_note", { p_note_id: a.id, p_version: 1, p_status: "merged", p_task_key: "idea:x" })).toMatchObject({ ok: false, blocked_by: "server/" });
    expect(await rpc("a")("decide_live_note", { p_note_id: a.id, p_version: 1, p_status: "blocked", p_reason: "Collides with server/", p_paths: ["server/"] })).toMatchObject({ ok: true, status: "blocked", version: 2 });
    // The same answer again changes nothing; an old version is answered with the current one.
    expect(await rpc("a")("decide_live_note", { p_note_id: a.id, p_version: 2, p_status: "blocked", p_reason: "Collides with server/" })).toMatchObject({ ok: true, unchanged: true });
    expect(await rpc("a")("decide_live_note", { p_note_id: a.id, p_version: 1, p_status: "rejected" })).toMatchObject({ ok: false, current: 2 });
    // The run ends: it can go in. A merged note is final.
    await db.psql(`update public.task_reservations set status = 'released' where project_id = '${P}'`);
    expect(await rpc("a")("decide_live_note", { p_note_id: a.id, p_version: 2, p_status: "merged", p_task_key: "idea:x" })).toMatchObject({ ok: true, status: "merged" });
    expect(await rpc("a")("decide_live_note", { p_note_id: a.id, p_version: 3, p_status: "rejected" })).toMatchObject({ unchanged: true, status: "merged" });
    // Comments are never decided.
    const c = (await rpc("b")("add_live_note", { p_project_id: P, p_kind: "comment", p_path: null, p_line: null, p_sha: null, p_body: "c" })) as { id: string };
    expect(await fails(rpc("a")("decide_live_note", { p_note_id: c.id, p_version: 1, p_status: "merged" }))).toMatch(/bad_live_note/);
  });

  it("at most 30 notes a minute per person, and members (not outsiders) read them", async () => {
    let limited = "";
    for (let i = 0; i < 40 && !limited; i++) {
      const r = await fails(rpc("b")("add_live_note", { p_project_id: P, p_kind: "comment", p_path: null, p_line: null, p_sha: null, p_body: `n${i}` }));
      if (r !== "ok") limited = r;
    }
    expect(limited).toMatch(/live_rate_limited/);
    const asUser = async (who: string) => q(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${who}', true); select count(*) from public.live_notes; commit;`).then((s) => Number(s.split(/\r?\n/).filter(Boolean).pop()));
    expect(await asUser(h.USERS.v)).toBeGreaterThan(0);
    expect(await asUser(h.USERS.x)).toBe(0);
  });
});
