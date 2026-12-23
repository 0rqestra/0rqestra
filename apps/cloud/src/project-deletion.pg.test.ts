// Permanent project deletion (supabase/migrations/20261223110000_project_deletion.sql) against a real PostgreSQL with every migration: who may delete, the three
// confirmations the database keeps count of, what goes and what stays, and the cleanup that is finished later, by the worker and by the owner's app.
// Storage and Vault are stand-ins with the same tables; the servers' part (containers and folders) is in hosting/purge.test.ts and docker.real.test.ts.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/project-deletion.pg.test.ts
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a" | "b" | "v" | "x", string>;
}
interface Deletion {
  id: string;
  kind: string;
  project: string;
  name: string | null;
  state: string;
  stage: string;
  hosting_left: number;
  files_left: number;
}

const enabled = Boolean(process.env.PG_BIN);
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string; // the owner
let B: string; // an editor
let V: string; // a viewer
let X: string; // an outsider with a project of their own
const TEAM = "90000000-0000-4000-8000-000000000001";
const S = "90000000-0000-4000-8000-000000000002";
const TEAM_X = "90000000-0000-4000-8000-000000000003";
const OTHER = "90000000-0000-4000-8000-000000000004";
const HOSTED = `${S}-0123456789abcdef`;
const HOSTED_OTHER = `${OTHER}-0123456789abcdef`;
const NAME = "Padel & Co";
const SHA = "a".repeat(64);

const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const q = (v: unknown): string => (v === null || v === undefined ? "null" : `'${String(v).replace(/'/g, "''")}'`);
const asUser = async (user: string, sql: string) => lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
const asService = async (sql: string) => lastLine(await db.psql(`begin; set local role service_role; ${sql}; commit;`));
const one = async (sql: string) => lastLine(await db.psql(sql));
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
const begin = async (user: string, project = S, kind = "shared", name: string | null = null) => JSON.parse(await asUser(user, `select public.project_deletion_begin(${q(kind)}, ${q(project)}, ${q(name)})::text`)) as { session: string; name: string; expires_at: string; has: Record<string, number> };
const acknowledge = (user: string, session: string) => asUser(user, `select public.project_deletion_acknowledge('${session}')`);
const confirm = async (user: string, session: string, name = NAME) => JSON.parse(await asUser(user, `select public.project_deletion_confirm('${session}', ${q(name)})::text`)) as Deletion;
const remove = async (user: string, project = S, kind = "shared", name = NAME) => {
  const s = await begin(user, project, kind, kind === "solo" ? name : null);
  await acknowledge(user, s.session);
  return confirm(user, s.session, name);
};
const deletions = async (user: string) => JSON.parse(await asUser(user, "select public.project_deletions()::text")) as Deletion[];
const claimPurge = async (worker = "w1") => JSON.parse(await asService(`select public.hosting_purge_claim('${worker}', 60)::text`)) as { id: string; owner_id: string; project_id: string } | null;
const finishPurge = (id: string, ok = true, worker = "w1") => asService(`select public.hosting_purge_finish('${id}', '${worker}', ${ok}, ${ok ? "null" : "'docker did not answer'"})`);
const exists = () => one(`select count(*) from public.shared_projects where id = '${S}'`);
// Every row in the database that names the project: any table with a uuid or text column holding its id. The deletion's own record and the audit are the exceptions.
const traces = async (id: string) =>
  one(`create or replace function pg_temp.traces(p text) returns text language plpgsql as $f$
    declare c record; n bigint; found text := '';
    begin
      for c in select table_schema s, table_name t, column_name k from information_schema.columns join information_schema.tables using (table_schema, table_name)
        where table_type = 'BASE TABLE' and table_schema in ('public', 'private', 'storage', 'vault') and data_type in ('uuid', 'text') loop
        execute format('select count(*) from %I.%I where %I::text like %L', c.s, c.t, c.k, '%' || p || '%') into n;
        if n > 0 then found := found || c.s || '.' || c.t || '.' || c.k || ' '; end if;
      end loop;
      return coalesce(nullif(btrim(found), ''), 'none');
    end $f$; select pg_temp.traces('${id}');`);
// The project with something of everything in it, deployed by the editor (so the hosting is not in the owner's name) and served by worker w1.
const fill = async () => {
  await db.psql(`insert into public.project_workspaces (project_id, kind, status, created_by) values ('${S}', 'managed', 'ready', '${A}');
    insert into public.workspace_blobs (project_id, sha256, size, state, uploaded_by) values ('${S}', '${SHA}', 5, 'stored', '${B}');
    insert into public.workspace_files (project_id, path, sha256, size, updated_by) values ('${S}', 'index.html', '${SHA}', 5, '${B}');
    insert into storage.objects (bucket_id, name) values ('workspaces', '${S}/blobs/${SHA}');
    insert into public.team_messages (project_id, author_id, body) values ('${S}', '${B}', 'hi');
    insert into private.phase7_tree_preimages (source_table, original_row) values ('member_trees', jsonb_build_object('project_id', '${S}', 'tree', '{}'::jsonb));`);
  await asUser(B, `select public.publish_shared_tasks('${S}', '[{"key":"one","title":"One"}]'::jsonb)`);
  await asUser(B, `select public.acquire_reservation('${S}', 'run1', 'work', null, array['src/a.ts'])`);
  await asUser(B, `select public.save_member_tree('${S}', '{"nodes":[],"edges":[]}'::jsonb, 0)`);
  await asUser(B, `select public.hosting_secret_set('${HOSTED}', 'API_KEY', 'value-1234', '${S}')`);
  await asUser(B, `select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy')`);
  const r = JSON.parse(await asService("select public.hosting_claim('w1', 60)::text")) as { id: string };
  await asService(`select public.hosting_report('${B}', '${HOSTED}', '{"state":"running"}'::jsonb, 'https://x.example.test/')`);
  await asService(`select public.hosting_log_put('w1', '${B}', '${HOSTED}', 'build', 1, true, '["built"]'::jsonb)`);
  await asUser(B, `select public.hosting_create_link('${HOSTED}', 60, '\\x${"ab".repeat(32)}'::bytea)`);
  return r.id;
};
const deleteFiles = (user: string) => asUser(user, `with d as (delete from storage.objects where name like '${S}/%' returning 1) select count(*) from d`);

describe.skipIf(!enabled)("deleting a project for good, in PostgreSQL", () => {
  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_project_deletion_test");
    ({ a: A, b: B, v: V, x: X } = h.USERS);
    await db.psql(`create schema if not exists vault;
      create table vault.secrets (id uuid primary key default gen_random_uuid(), name text unique, description text, secret text not null);
      create function vault.create_secret(new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null) returns uuid language sql as $$ insert into vault.secrets (name, description, secret) values (new_name, new_description, new_secret) returning id $$;
      create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null, new_description text default null, new_key_id uuid default null) returns void language sql as $$ update vault.secrets set secret = coalesce(new_secret, secret) where id = secret_id $$;
      create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;`);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from public.hosting_requests; delete from public.hosted_projects; delete from private.hosting_purges; delete from private.project_deletions; delete from private.project_deletion_sessions;
      delete from storage.objects; delete from vault.secrets; delete from public.hosting_status; delete from public.workspace_blobs; delete from private.phase7_tree_preimages; delete from private.traffic_counts; delete from realtime.sent;
      delete from public.shared_projects; delete from public.teams where id in ('${TEAM}', '${TEAM_X}');
      update private.hosting_settings set enabled = true, max_pending = 5;
      insert into storage.buckets (id, name) values ('workspaces', 'workspaces'), ('cloud-projects', 'cloud-projects') on conflict do nothing;
      insert into public.teams (id, name, owner_id) values ('${TEAM}', 'Team', '${A}'), ('${TEAM_X}', 'X', '${X}');
      insert into public.team_members (team_id, user_id, role, email) values ('${TEAM}', '${A}', 'owner', 'a@x.test'), ('${TEAM}', '${B}', 'member', 'b@x.test'), ('${TEAM}', '${V}', 'viewer', 'v@x.test'), ('${TEAM_X}', '${X}', 'owner', 'x@x.test');
      insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${S}', '${TEAM}', ${q(NAME)}, 'acme', 'padel', '${A}'), ('${OTHER}', '${TEAM_X}', 'Other', 'acme', 'other', '${X}');`);
  });

  describe("the three confirmations", () => {
    it("delete nothing after the first or the second, and the project after the third", async () => {
      const s = await begin(A);
      expect(s).toMatchObject({ name: NAME, has: { members: 3 } });
      expect(await exists()).toBe("1");
      await acknowledge(A, s.session);
      expect(await exists()).toBe("1");
      expect((await confirm(A, s.session)).state).toBe("deleted");
      expect(await exists()).toBe("0");
    });

    it("cannot be skipped or taken out of order", async () => {
      const s = await begin(A);
      expect(await fails(confirm(A, s.session))).toMatch(/confirmation_out_of_order/);
      await acknowledge(A, s.session);
      expect(await fails(acknowledge(A, s.session))).toMatch(/confirmation_out_of_order/);
      expect(await fails(confirm(A, "00000000-0000-4000-8000-0000000000ff"))).toMatch(/confirmation_expired/);
      expect(await exists()).toBe("1");
    });

    it("need the project's exact name, and a wrong one deletes nothing and can be typed again", async () => {
      const s = await begin(A);
      await acknowledge(A, s.session);
      for (const wrong of ["padel & co", "Padel", ` ${NAME}`, `${NAME} `, ""]) expect(await fails(confirm(A, s.session, wrong)), wrong).toMatch(/wrong_project_name/);
      expect(await fails(asUser(A, `select public.project_deletion_confirm('${s.session}', null)`))).toMatch(/wrong_project_name/);
      expect(await exists()).toBe("1");
      // The name it has now, not the one it had when the confirmation was opened.
      await asUser(A, `update public.shared_projects set name = 'Renamed' where id = '${S}'`);
      expect(await fails(confirm(A, s.session))).toMatch(/wrong_project_name/);
      expect((await confirm(A, s.session, "Renamed")).state).toBe("deleted");
    });

    it("run out, work once, and are gone after a cancel", async () => {
      let s = await begin(A);
      await acknowledge(A, s.session);
      await db.psql("update private.project_deletion_sessions set expires_at = now() - interval '1 second'");
      expect(await fails(confirm(A, s.session))).toMatch(/confirmation_expired/);
      s = await begin(A);
      await acknowledge(A, s.session);
      expect(await asUser(A, `select public.project_deletion_cancel('${s.session}')`)).toBe("t");
      expect(await fails(confirm(A, s.session))).toMatch(/confirmation_expired/);
      expect(await exists()).toBe("1");
      s = await begin(A);
      await acknowledge(A, s.session);
      await confirm(A, s.session);
      expect(await fails(confirm(A, s.session))).toMatch(/confirmation_expired/);
      // Ten minutes, no more.
      expect(await one(`select max(expires_at - created_at) <= interval '10 minutes' from private.project_deletion_sessions`)).not.toBe("f");
    });

    it("are for one project and one person", async () => {
      // The owner of another project cannot use A's confirmation, and it never reaches theirs.
      const s = await begin(A);
      expect(await fails(acknowledge(X, s.session))).toMatch(/confirmation_expired/);
      await acknowledge(A, s.session);
      for (const u of [B, V, X]) expect(await fails(confirm(u, s.session))).toMatch(/confirmation_expired/);
      expect(await fails(confirm(A, s.session, "Other"))).toMatch(/wrong_project_name/);
      expect(await one("select count(*) from public.shared_projects")).toBe("2");
      await confirm(A, s.session);
      expect(await one(`select count(*) from public.shared_projects where id = '${OTHER}'`)).toBe("1");
      // Beginning again makes the earlier confirmation worthless.
      const x1 = await begin(X, OTHER);
      await begin(X, OTHER);
      expect(await fails(acknowledge(X, x1.session))).toMatch(/confirmation_expired/);
    });

    it("end when the project changes owner, and the former owner cannot begin again", async () => {
      const s = await begin(A);
      await acknowledge(A, s.session);
      await asUser(A, `select public.offer_team_ownership('${TEAM}', '${B}')`);
      expect(await asUser(B, `select public.respond_team_ownership('${TEAM}', true)`)).toBe("accepted");
      expect(await fails(confirm(A, s.session))).toMatch(/confirmation_expired/);
      expect(await fails(begin(A))).toMatch(/not_project_owner/);
      // Even a confirmation that somehow survived is checked against who owns it now.
      await db.psql(`insert into private.project_deletion_sessions (id, user_id, kind, project, name, step) values ('90000000-0000-4000-8000-0000000000aa', '${A}', 'shared', '${S}', ${q(NAME)}, 2)`);
      expect(await fails(confirm(A, "90000000-0000-4000-8000-0000000000aa"))).toMatch(/not_project_owner/);
      expect(await exists()).toBe("1");
      expect((await remove(B)).state).toBe("deleted");
    });
  });

  describe("who may", () => {
    it("is the owner alone: not an editor, a viewer, an outsider, a visitor or a worker", async () => {
      for (const u of [B, V, X]) expect(await fails(begin(u)), u).toMatch(/not_project_owner/);
      for (const role of ["anon", "service_role", "hosting_worker", "cloud_worker"]) {
        for (const call of [`project_deletion_begin('shared', '${S}')`, `project_deletion_confirm(gen_random_uuid(), 'x')`]) {
          expect(await fails(db.psql(`begin; set local role ${role}; select public.${call}; commit;`)), `${role} ${call}`).toMatch(/permission denied/);
        }
      }
      expect(await fails(db.psql(`begin; set local role authenticated; select public.project_deletion_begin('shared', '${S}'); commit;`))).toMatch(/not_signed_in/);
      expect(await exists()).toBe("1");
    });

    it("cannot be got around: no direct delete of a project or a team by anyone, the owner included, and no table can be written", async () => {
      for (const u of [A, B, V, X]) {
        for (const sql of [`delete from public.shared_projects where id = '${S}'`, `delete from public.teams where id = '${TEAM}'`]) expect(await fails(asUser(u, sql)), sql).toMatch(/permission denied/);
      }
      for (const table of ["project_deletion_sessions", "project_deletions", "hosting_purges"]) {
        for (const role of ["anon", "authenticated", "hosting_worker"]) expect(await fails(db.psql(`begin; set local role ${role}; select * from private.${table}; commit;`)), `${role} ${table}`).toMatch(/permission denied/);
      }
      expect(await fails(asUser(A, `select public.delete_empty_team('${TEAM}')`))).toMatch(/team_has_projects/);
      expect(await fails(asUser(B, `select public.delete_empty_team('${TEAM}')`))).toMatch(/not_team_owner/);
      expect(await exists()).toBe("1");
    });

    it("does not let the editor who made the first deploy delete the shared hosting as if it were a project of their own", async () => {
      await fill();
      expect(await one(`select owner_id from public.hosted_projects where project_id = '${HOSTED}'`)).toBe(B);
      expect(await fails(begin(B, HOSTED, "solo", "x"))).toMatch(/not_project_owner/);
      expect(await fails(begin(B, S, "solo", "x"))).toMatch(/not_project_owner/);
      expect(await one("select count(*) from public.hosted_projects")).toBe("1");
    });
  });

  describe("what goes, and what stays", () => {
    it("takes everything of the project's at once: access, tickets, tasks, trees, chat, links, secrets, history", async () => {
      const request = await fill();
      expect((await begin(A)).has).toMatchObject({ members: 3, files: 1, bytes: 5, hosted: 1, secrets: 1 });
      const d = await remove(A);
      expect(d).toMatchObject({ state: "deleting", stage: "hosting", hosting_left: 1, files_left: 1, name: NAME });
      // Members see no project, and the hosted address answers no.
      for (const u of [A, B, V]) expect(await asUser(u, "select count(*) from public.shared_projects"), u).toBe("0");
      expect(JSON.parse(await asService(`select public.hosting_check('${B}', '${HOSTED}', '${B}', '\\x${"ab".repeat(32)}'::bytea)::text`))).toMatchObject({ allow: false, reason: "unknown" });
      // The secret values are out of Vault, and the worker that held a deploy can no longer read them, the files or the workspace.
      expect(await one("select count(*) from vault.secrets")).toBe("0");
      expect(await fails(asService(`select public.hosting_secrets_for_project('w1', '${B}', '${HOSTED}')`))).toMatch(/hosting_no_such_project/);
      expect(await fails(asService(`select public.hosting_workspace_open('${request}', 'w1')`))).toMatch(/hosting_no_such_request/);
      expect(await asService(`select public.hosting_finish('${request}', 'w1', 'done', 'x')`)).toBe("f");
      // Those who are here now are told.
      expect(await one("select count(*) from realtime.sent where event = 'project_deleted'")).toBe("1");
      // What is left is only the work that remains.
      expect((await traces(S)).split(" ").sort()).toEqual(["private.hosting_purges.project_id", "private.project_deletions.project", "public.hosting_audit.project_id", "public.workspace_blobs.project_id", "storage.objects.name"]);
    });

    it("leaves other projects, accounts and friendships alone", async () => {
      await db.psql(`insert into public.friendships (requester_id, addressee_id, status) values ('${A}', '${B}', 'accepted') on conflict do nothing`);
      const people = await one("select count(*) from auth.users");
      await asUser(X, `select public.hosting_secret_set('${HOSTED_OTHER}', 'API_KEY', 'theirs-1234', '${OTHER}')`);
      await db.psql(`insert into storage.objects (bucket_id, name) values ('workspaces', '${OTHER}/blobs/${SHA}')`);
      await fill();
      await remove(A);
      await deleteFiles(A);
      expect(await one("select count(*) from auth.users")).toBe(people);
      expect(await one("select count(*) from public.friendships where status = 'accepted'")).not.toBe("0");
      expect(await one(`select count(*) from public.hosted_projects where project_id = '${HOSTED_OTHER}'`)).toBe("1");
      expect(await one("select secret from vault.secrets")).toBe("theirs-1234");
      expect(await one("select name from storage.objects")).toBe(`${OTHER}/blobs/${SHA}`);
    });

    it("keeps a team that has another project, and removes one that was only this project's members", async () => {
      await db.psql(`insert into public.shared_projects (team_id, name, repo_owner, repo_name, created_by) values ('${TEAM}', 'Second', 'acme', 'second', '${A}')`);
      await remove(A);
      expect(await one(`select count(*) from public.team_members where team_id = '${TEAM}'`)).toBe("3");
      const second = await one(`select id from public.shared_projects where team_id = '${TEAM}'`);
      await remove(A, second, "shared", "Second");
      expect(await one(`select count(*) from public.teams where id = '${TEAM}'`)).toBe("0");
    });

    it("reaches hosting that its first owner has since made private", async () => {
      await fill();
      await asUser(B, `select public.hosting_set_access('${HOSTED}', 'private')`);
      await remove(A);
      expect(await one("select count(*) from public.hosted_projects")).toBe("0");
      expect((await deletions(A))[0]).toMatchObject({ hosting_left: 1 });
    });
  });

  describe("the cleanup afterwards", () => {
    it("is 'deleted' only when the server and Storage are both clean, and then remembers no name", async () => {
      await fill();
      const d = await remove(A);
      const purge = (await claimPurge())!;
      expect(purge).toMatchObject({ owner_id: B, project_id: HOSTED });
      expect(await finishPurge(purge.id)).toBe("t");
      expect((await deletions(A))[0]).toMatchObject({ id: d.id, state: "deleting", stage: "files", hosting_left: 0, files_left: 1, name: NAME });
      const files = JSON.parse(await asUser(A, `select public.project_deletion_files('${d.id}')::text`)) as { files: { bucket: string; name: string }[] };
      expect(files.files).toEqual([{ bucket: "workspaces", name: `${S}/blobs/${SHA}` }]);
      expect(await deleteFiles(A)).toBe("1");
      const done = JSON.parse(await asUser(A, `select public.project_deletion_files('${d.id}')::text`)) as { files: unknown[]; deletion: Deletion };
      expect(done).toMatchObject({ files: [], deletion: { state: "deleted", stage: "done", name: null } });
      expect((await traces(S)).split(" ").sort()).toEqual(["private.project_deletions.project", "public.hosting_audit.project_id"]);
    });

    it("lets only the person who deleted the project delete its files, and nobody else's", async () => {
      await fill();
      await db.psql(`insert into storage.objects (bucket_id, name) values ('workspaces', '${OTHER}/blobs/${SHA}')`);
      const d = await remove(A);
      for (const u of [V, X]) expect(await deleteFiles(u), u).toBe("0");
      expect(await fails(asUser(B, `select public.project_deletion_files('${d.id}')`))).toMatch(/unknown_deletion/);
      expect(await deletions(B)).toEqual([]);
      expect(await fails(db.psql(`begin; set local role hosting_worker; delete from storage.objects; commit;`))).toMatch(/permission denied/);
      expect(await asUser(A, `with d as (delete from storage.objects returning 1) select count(*) from d`)).toBe("1");
      expect(await one("select name from storage.objects")).toBe(`${OTHER}/blobs/${SHA}`);
    });

    it("waits for a worker that is offline, gives the work to no other worker, and gives it out again when one stopped in the middle", async () => {
      await fill();
      await remove(A);
      expect(await claimPurge("w2")).toBeNull();
      await db.psql("update private.hosting_purges set created_at = now() - interval '10 minutes'");
      expect((await deletions(A))[0]!.state).toBe("cleanup_pending");
      const first = (await claimPurge())!;
      expect(await claimPurge()).toBeNull();
      await db.psql("update private.hosting_purges set lease_until = now() - interval '1 second'");
      const again = (await claimPurge())!;
      expect(again.id).toBe(first.id);
      expect(await finishPurge(again.id, true, "w2")).toBe("f");
      expect(await finishPurge(again.id)).toBe("t");
      expect(await finishPurge(again.id)).toBe("f");
    });

    it("tries again after a failure, later each time, gives up after ten, says so, and starts over when the owner asks", async () => {
      await fill();
      const d = await remove(A);
      for (let i = 1; i <= 10; i += 1) {
        const p = (await claimPurge())!;
        expect(await finishPurge(p.id, false)).toBe("t");
        expect(await claimPurge()).toBeNull();
        if (i < 10) expect((await deletions(A))[0]!.state).toBe("cleanup_pending");
        await db.psql("update private.hosting_purges set next_try_at = now()");
      }
      expect((await deletions(A))[0]!.state).toBe("cleanup_failed");
      expect(await fails(asUser(B, `select public.project_deletion_retry('${d.id}')`))).toMatch(/unknown_deletion/);
      expect(JSON.parse(await asUser(A, `select public.project_deletion_retry('${d.id}')::text`))).toMatchObject({ hosting_left: 1 });
      expect(await finishPurge((await claimPurge())!.id)).toBe("t");
      expect((await deletions(A))[0]).toMatchObject({ hosting_left: 0, stage: "files" });
    });

    it("needs no worker for a project that was never taken by one", async () => {
      await asUser(B, `select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy')`);
      expect((await remove(A)).state).toBe("deleted");
      expect(await one("select count(*) from public.hosting_requests")).toBe("0");
      expect(await asService("select public.hosting_claim('w1', 60)")).toBe("null");
    });
  });

  describe("nothing brings it back", () => {
    it("not a late word from the worker, not an old app that asks for hosting, not a member's old session", async () => {
      await fill();
      await remove(A);
      await asService(`select public.hosting_report('${B}', '${HOSTED}', '{"state":"running"}'::jsonb, 'https://x.example.test/')`);
      expect(await one("select count(*) from public.hosting_status")).toBe("0");
      expect(await fails(asService(`select public.hosting_log_put('w1', '${B}', '${HOSTED}', 'runtime', 0, null, '["late"]'::jsonb)`))).toMatch(/hosting_no_such_project/);
      for (const u of [A, B]) {
        expect(await fails(asUser(u, `select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy')`))).toMatch(/not_project_member/);
        expect(await fails(asUser(u, `select public.hosting_request('${HOSTED}', 'deploy')`))).toMatch(/project_deleted/);
        expect(await fails(asUser(u, `select public.hosting_secret_set('${HOSTED}', 'A_KEY', 'x1234')`))).toMatch(/project_deleted/);
        expect(await fails(asUser(u, `select public.begin_workspace_upload('${S}', '${SHA}', 5)`))).toMatch(/not_workspace_writer/);
        expect(await fails(asUser(u, `insert into public.shared_projects (id, team_id, name, repo_owner, repo_name) values ('${S}', '${TEAM}', 'x', 'a', 'b')`))).toMatch(/permission denied/);
      }
      expect(await fails(asUser(A, `insert into storage.objects (bucket_id, name) values ('workspaces', '${S}/blobs/${"b".repeat(64)}')`))).toMatch(/row-level security/);
    });

    it("and a member who was away is told that it is gone, but nothing about a project that is not, or a solo project of someone else", async () => {
      const gone = (user: string, ...ids: string[]) => asUser(user, `select coalesce(nullif(array_to_string(public.deleted_projects(array[${ids.map(q).join(", ")}]::text[]), ','), ''), 'none')`);
      expect(await gone(B, S, OTHER)).toBe("none");
      await remove(A);
      await remove(A, "local-1", "solo", "Mine");
      expect(await gone(B, S, OTHER, "local-1")).toBe(S);
      expect((await gone(A, S, "local-1")).split(",").sort()).toEqual([S, "local-1"].sort());
      expect(await fails(db.psql(`begin; set local role anon; select public.deleted_projects(array['${S}']); commit;`))).toMatch(/permission denied/);
    });
    it("and deleting it once more is refused without doing anything", async () => {
      await remove(A);
      expect(await fails(begin(A))).toMatch(/not_project_owner/);
      expect(await one("select count(*) from private.project_deletions")).toBe("1");
    });
  });

  describe("a solo project", () => {
    it("goes with its hosting and its own files, in the same three steps, and does not touch the same name of someone else", async () => {
      for (const u of [A, B]) await asUser(u, "select public.hosting_request('p_solo', 'deploy')");
      await asUser(A, "select public.hosting_secret_set('p_solo', 'API_KEY', 'mine-1234')");
      await asService("select public.hosting_claim('w1', 60)");
      await db.psql(`insert into storage.objects (bucket_id, name) values ('cloud-projects', '${A}/p_solo/index.html'), ('cloud-projects', '${B}/p_solo/index.html'), ('cloud-projects', '${A}/p_solo2/index.html')`);
      expect(await fails(remove(A, "p_solo", "solo", ""))).toMatch(/unknown_project/);
      const d = await remove(A, "p_solo", "solo", "My game");
      expect(d).toMatchObject({ kind: "solo", hosting_left: 1, files_left: 1 });
      expect(await one("select owner_id from public.hosted_projects")).toBe(B);
      expect(await one("select count(*) from vault.secrets")).toBe("0");
      await finishPurge((await claimPurge())!.id);
      expect(await asUser(A, "with d as (delete from storage.objects where name like '%p_solo/%' returning 1) select count(*) from d")).toBe("1");
      expect((await deletions(A))[0]!.state).toBe("deleted");
      expect(await one("select count(*) from storage.objects")).toBe("2");
      // It stays gone for its owner, and B's is still theirs to use.
      expect(await fails(asUser(A, "select public.hosting_request('p_solo', 'deploy')"))).toMatch(/project_deleted/);
      expect(await asUser(B, "select public.hosting_request('p_solo', 'stop')")).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("that was never in the cloud is finished at once", async () => {
      expect((await remove(A, "p_local", "solo", "Notes")).state).toBe("deleted");
    });
  });
});
