// The hosting worker's ticket for the shared workspace (supabase/migrations/20261222100000_hosting_workspace.sql) against a real PostgreSQL with
// every migration: only for a deploy this worker holds right now, only for the person who asked while they are still an editor, only for the
// project's own workspace server, and only briefly. Checked with the same check_workspace_ticket the workspace server calls.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/hosting-workspace.pg.test.ts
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
const TEAM = "40000000-0000-4000-8000-000000000001";
const S = "40000000-0000-4000-8000-000000000002";
const ENDPOINT = "https://workspace.test";
const KEY = "0123456789abcdef";
const HOSTED = `${S}-${KEY}`;

const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const asUser = async (user: string, sql: string) => lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
const asService = async (sql: string) => lastLine(await db.psql(`begin; set local role service_role; ${sql}; commit;`));
const asAnon = async (sql: string) => lastLine(await db.psql(`begin; set local role anon; ${sql}; commit;`));
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
// A deploy that member B asked for, claimed by worker w1.
const claimed = async (action = "deploy", asker = B): Promise<string> => {
  await asUser(asker, `select public.hosting_request_shared('${S}', '${HOSTED}', '${action}')`);
  const row = JSON.parse(await asService("select public.hosting_claim('w1', 60)::text")) as Record<string, string | null>;
  return row.id as string;
};
const ticketFor = async (request: string, worker = "w1") => JSON.parse(await asService(`select public.hosting_workspace_ticket('${request}', '${worker}')::text`)) as { ticket: string; endpoint: string; project: string; expires_at: string };

describe.skipIf(!enabled)("the hosting worker's workspace ticket, in PostgreSQL", () => {
  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_hosting_workspace_test");
    ({ a: A, b: B, v: V, x: X } = h.USERS);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.workspace_tickets; delete from public.project_workspace_revocations; delete from public.project_workspaces; delete from public.hosting_requests;
      delete from public.hosting_status; delete from public.hosting_audit; delete from public.hosted_projects; delete from public.project_artifacts;
      delete from public.shared_projects; delete from public.teams; delete from private.traffic_counts;
      update private.hosting_settings set enabled = true, max_pending = 5;
      insert into public.teams (id, name, owner_id) values ('${TEAM}', 'Team', '${A}');
      insert into public.team_members (team_id, user_id, role, email) values ('${TEAM}', '${A}', 'owner', 'a@x.test'), ('${TEAM}', '${B}', 'member', 'b@x.test'), ('${TEAM}', '${V}', 'viewer', 'v@x.test');
      insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${S}', '${TEAM}', 'Padel', 'acme', 'padel', '${A}');
      insert into public.project_workspaces (project_id, kind, endpoint, status, created_by) values ('${S}', 'remote', '${ENDPOINT}', 'ready', '${A}');`);
  });

  it("says in the claim which shared project a request is for and who asked", async () => {
    await asUser(B, `select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy')`);
    const row = JSON.parse(await asService("select public.hosting_claim('w1', 60)::text")) as Record<string, unknown>;
    expect(row).toMatchObject({ project_id: HOSTED, action: "deploy", shared_project_id: S, requested_by: B });
  });

  it("gives the person who asked a ticket that the workspace server accepts, for this project and this server only, for ten minutes", async () => {
    const t = await ticketFor(await claimed());
    expect(t).toMatchObject({ endpoint: ENDPOINT, project: S });
    expect(t.ticket).toMatch(/^[0-9a-f]{64}$/);
    const minutes = (Date.parse(t.expires_at) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9);
    expect(minutes).toBeLessThanOrEqual(10.1);
    // What the workspace server asks (public.check_workspace_ticket, with the publishable key): it is B, a member, for this project and server.
    expect(await asAnon(`select user_id || ' ' || role from public.check_workspace_ticket('${t.ticket}', '${ENDPOINT}', '${S}')`)).toBe(`${B} member`);
    expect(await asAnon(`select count(*) from public.check_workspace_ticket('${t.ticket}', 'https://elsewhere.test', '${S}')`)).toBe("0");
    expect(await asAnon(`select count(*) from public.check_workspace_ticket('${t.ticket}', '${ENDPOINT}', '${TEAM}')`)).toBe("0");
  });

  it("is only for a deploy that this worker holds right now", async () => {
    const id = await claimed();
    expect(await fails(ticketFor(id, "w2"))).toMatch(/hosting_no_such_request/);
    expect(await fails(ticketFor("40000000-0000-4000-8000-0000000000ff"))).toMatch(/hosting_no_such_request/);
    await db.psql(`update public.hosting_requests set lease_until = now() - interval '1 second' where id = '${id}'`);
    expect(await fails(ticketFor(id))).toMatch(/hosting_no_such_request/);
    // Not a deploy: nothing else reads files. (Deploy first, so the later commands are allowed, then a stop.)
    await db.psql(`update public.hosting_requests set status = 'done', finished_at = now()`);
    await db.psql(`delete from public.workspace_tickets`);
    const stop = await claimed("stop");
    expect(await fails(ticketFor(stop))).toMatch(/hosting_no_such_request/);
    expect(lastLine(await db.psql("select count(*) from public.workspace_tickets"))).toBe("0");
  });

  it("is refused when the person who asked is no longer an editor, or was shut out of the workspace", async () => {
    const id = await claimed();
    await db.psql(`update public.team_members set role = 'viewer' where user_id = '${B}'`);
    expect(await fails(ticketFor(id))).toMatch(/hosting_requester_not_editor/);
    await db.psql(`update public.team_members set role = 'member' where user_id = '${B}'`);
    await db.psql(`insert into public.project_workspace_revocations (project_id, user_id, revoked_by) values ('${S}', '${B}', '${A}')`);
    expect(await fails(ticketFor(id))).toMatch(/workspace_access_revoked/);
    await db.psql(`delete from public.project_workspace_revocations; delete from public.team_members where user_id = '${B}'`);
    expect(await fails(ticketFor(id))).toMatch(/hosting_requester_not_editor/);
    expect(lastLine(await db.psql("select count(*) from public.workspace_tickets"))).toBe("0");
  });

  it("is refused when the workspace is not ready, or the hosting is not shared with the project", async () => {
    const id = await claimed();
    await db.psql(`update public.project_workspaces set status = 'disabled'`);
    expect(await fails(ticketFor(id))).toMatch(/no_workspace/);
    await db.psql(`update public.project_workspaces set status = 'ready'; update public.hosted_projects set access = 'private', shared_project_id = null`);
    expect(await fails(ticketFor(id))).toMatch(/hosting_not_shared/);
  });

  it("cannot be called by a person or by the public, only by the worker's role", async () => {
    const id = await claimed();
    expect(await fails(asUser(B, `select public.hosting_workspace_ticket('${id}', 'w1')`))).toMatch(/permission denied/);
    expect(await fails(asUser(X, `select public.hosting_workspace_ticket('${id}', 'w1')`))).toMatch(/permission denied/);
    expect(await fails(asAnon(`select public.hosting_workspace_ticket('${id}', 'w1')`))).toMatch(/permission denied/);
    expect(lastLine(await db.psql("select count(*) from public.workspace_tickets"))).toBe("0");
  });
});
