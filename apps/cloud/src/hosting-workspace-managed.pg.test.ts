// A deploy and the file view read the same files (supabase/migrations/20261222140000_hosting_workspace_managed.sql) against a real PostgreSQL with every migration.
// The file view is built from the workspace's change log (workspace_changes, what apps/desktop/src/main/live/live-feed.ts reads); a deploy gets the list of files
// that hosting_workspace_open makes. These tests make the files the way members do (an upload, a commit), and show that the two are the same files at the same version,
// also after a change, a removal and a rename; that the hosting worker may read a stored content only while it holds a deploy of that project; and who may not.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/hosting-workspace-managed.pg.test.ts
import crypto from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  USERS: Record<"a" | "b" | "v", string>;
}

const enabled = Boolean(process.env.PG_BIN);
let db: Awaited<ReturnType<Harness["createDatabase"]>>;
let A: string;
let B: string;
let V: string;
const TEAM = "80000000-0000-4000-8000-000000000001";
const S = "80000000-0000-4000-8000-000000000002";
const OTHER = "80000000-0000-4000-8000-000000000004";
const HOSTED = `${S}-0123456789abcdef`;
const WORKER_USER = "f0000000-0000-4000-8000-0000000000c1";
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

const lastLine = (out: string) => out.split(/\r?\n/).filter(Boolean).pop() ?? "null";
const q = (v: unknown): string => (v === null || v === undefined ? "null" : typeof v === "boolean" || typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const asUser = async (user: string, sql: string) => lastLine(await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); ${sql}; commit;`));
const asService = async (sql: string) => lastLine(await db.psql(`begin; set local role service_role; ${sql}; commit;`));
const fails = async (p: Promise<unknown>) => {
  try {
    await p;
    return "no error";
  } catch (e) {
    return String((e as Error).message);
  }
};
// A file as a member makes it: room asked for, the content stored, the path committed to it. `base` is the version the member last saw.
const write = async (user: string, rel: string, text: string, base: string | null = null) => {
  const h = sha(text);
  await asUser(user, `select public.begin_workspace_upload('${S}', '${h}', ${Buffer.byteLength(text)})`);
  await db.psql(`update public.workspace_blobs set state = 'stored' where project_id = '${S}' and sha256 = '${h}'`);
  await db.psql(`insert into storage.objects (bucket_id, name) values ('workspaces', '${S}/blobs/${h}') on conflict do nothing`);
  return JSON.parse(await asUser(user, `select public.commit_workspace_file('${S}', ${q(rel)}, ${q(base)}, '${h}')::text`)) as Record<string, unknown>;
};
const remove = (user: string, rel: string, base: string) => asUser(user, `select public.delete_workspace_file('${S}', ${q(rel)}, '${base}')::text`);
// What the file view shows: the change log read from the start, applied in order.
const viewOf = async (user: string) => {
  const r = JSON.parse(await asUser(user, `select public.workspace_changes('${S}', 0, 500)::text`)) as { head: number; events: { kind: string; path: string; from?: string | null; sha256?: string | null }[] };
  const tree = new Map<string, string>();
  for (const e of r.events) {
    if (e.kind === "file.put" && e.sha256) tree.set(e.path, e.sha256);
    else if (e.kind === "file.delete") tree.delete(e.path);
    else if (e.kind === "file.rename" && e.from) { const v = tree.get(e.from); tree.delete(e.from); if (v) tree.set(e.path, v); }
  }
  return { head: Number(r.head), tree: Object.fromEntries([...tree].sort()) };
};
let request = "";
const open = async (worker = "w1") => JSON.parse(await asService(`select public.hosting_workspace_open('${request}', '${worker}')::text`)) as { kind: string; project: string; head: number; bucket: string; files: { path: string; sha256: string; size: number }[] };
const manifest = (o: { files: { path: string; sha256: string }[] }) => Object.fromEntries(o.files.map((f) => [f.path, f.sha256]).sort());

describe.skipIf(!enabled)("a deploy and the file view read the same files, in PostgreSQL", () => {
  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_hosting_managed_test");
    ({ a: A, b: B, v: V } = h.USERS);
    await db.psql(`insert into auth.users (id, email) values ('${WORKER_USER}', 'hw@workers.test') on conflict do nothing`);
  }, 180_000);
  afterAll(async () => {
    await db?.drop();
  });
  beforeEach(async () => {
    await db.psql(`delete from storage.objects; delete from public.workspace_events; delete from public.workspace_heads; delete from public.workspace_files; delete from public.workspace_blobs;
      delete from public.hosting_secrets; delete from public.hosting_logs; delete from public.hosting_requests; delete from public.hosting_audit; delete from public.hosted_projects;
      delete from public.project_workspace_revocations; delete from public.project_workspaces; delete from public.shared_projects; delete from public.teams where id = '${TEAM}';
      update private.hosting_settings set enabled = true, max_pending = 5;
      insert into storage.buckets (id, name) values ('workspaces', 'workspaces') on conflict do nothing;
      insert into public.teams (id, name, owner_id) values ('${TEAM}', 'Team', '${A}');
      insert into public.team_members (team_id, user_id, role, email) values ('${TEAM}', '${A}', 'owner', 'a@x.test'), ('${TEAM}', '${B}', 'member', 'b@x.test'), ('${TEAM}', '${V}', 'viewer', 'v@x.test') on conflict do nothing;
      insert into public.shared_projects (id, team_id, name, repo_owner, repo_name, created_by) values ('${S}', '${TEAM}', 'Padel', 'acme', 'padel', '${A}');
      insert into public.project_workspaces (project_id, kind, endpoint, status, created_by) values ('${S}', 'managed', null, 'ready', '${A}');`);
    // Edwin (A) and Kevin (B) work; Kevin asks for a deploy, and worker w1 takes it.
    await write(A, "index.html", "<h1>padel</h1>");
    await write(A, "src/server.js", "console.log(1)");
    await asUser(B, `select public.hosting_request_shared('${S}', '${HOSTED}', 'deploy')`);
    request = JSON.parse(await asService("select public.hosting_claim('w1', 60)::text")).id as string;
  });

  it("gives a deploy the files of the workspace and the version they are at, and they are the files the file view shows", async () => {
    const o = await open();
    expect(o).toMatchObject({ kind: "managed", project: S, bucket: "workspaces" });
    const a = await viewOf(A);
    expect(manifest(o)).toEqual(a.tree);
    expect(o.head).toBe(a.head);
    expect(Object.keys(manifest(o))).toEqual(["index.html", "src/server.js"]);
    // Kevin sees the same files as Edwin.
    expect(await viewOf(B)).toEqual(a);
  });

  it("follows a change by either member, a removal and a rename: the view and the deploy stay the same files at the same version", async () => {
    const first = await write(B, "index.html", "<h1>padel v2</h1>", sha("<h1>padel</h1>"));
    expect(first).toBeTruthy();
    await write(A, "style.css", "body{}");
    await remove(B, "src/server.js", sha("console.log(1)"));
    const o = await open();
    const v = await viewOf(A);
    expect(manifest(o)).toEqual(v.tree);
    expect(o.head).toBe(v.head);
    expect(manifest(o)).toEqual({ "index.html": sha("<h1>padel v2</h1>"), "style.css": sha("body{}") });
    // A change after the deploy took its list moves the view on and leaves the list as it was: that is the version the deploy says it used.
    await write(A, "late.txt", "later");
    const after = await viewOf(A);
    expect(after.head).toBeGreaterThan(o.head);
    expect(Object.keys(manifest(o))).not.toContain("late.txt");
    expect(Object.keys(after.tree)).toContain("late.txt");
  });

  it("is needed: the ticket that 20261222100000 made is for a workspace server, and a Cloud workspace has none", async () => {
    expect(await fails(asService(`select public.hosting_workspace_ticket('${request}', 'w1')`))).toBeTruthy();
    expect((await open()).kind).toBe("managed");
  });

  it("still gives a project on a workspace server its ticket, as before", async () => {
    await db.psql(`update public.project_workspaces set kind = 'remote', endpoint = 'https://ws.example.test' where project_id = '${S}'`);
    const o = JSON.parse(await asService(`select public.hosting_workspace_open('${request}', 'w1')::text`)) as Record<string, unknown>;
    expect(o).toMatchObject({ kind: "remote", project: S, endpoint: "https://ws.example.test" });
    expect(String(o.ticket)).toMatch(/^[0-9a-f]{64}$/);
    expect(o.files).toBeUndefined();
  });

  it("does not accept a change made on an old version: the second writer is told, nothing is overwritten", async () => {
    await write(A, "shared.txt", "one");
    await write(A, "shared.txt", "two", sha("one"));
    const clash = await fails(write(B, "shared.txt", "three", sha("one")));
    expect(clash).toBeTruthy();
    expect((await open()).files.find((f) => f.path === "shared.txt")!.sha256).toBe(sha("two"));
  });

  it("is for the person who asked while they are still an editor, and for a ready workspace, and for a deploy this worker holds", async () => {
    await db.psql(`update public.team_members set role = 'viewer' where user_id = '${B}'`);
    expect(await fails(open())).toMatch(/hosting_requester_not_editor/);
    await db.psql(`update public.team_members set role = 'member' where user_id = '${B}'; insert into public.project_workspace_revocations (project_id, user_id, revoked_by) values ('${S}', '${B}', '${A}')`);
    expect(await fails(open())).toMatch(/workspace_access_revoked/);
    await db.psql("delete from public.project_workspace_revocations");
    await db.psql("update public.project_workspaces set status = 'disabled'");
    expect(await fails(open())).toMatch(/no_workspace/);
    await db.psql("update public.project_workspaces set status = 'ready'");
    expect(await fails(open("w2"))).toMatch(/hosting_no_such_request/);
    for (const role of ["anon", "authenticated"]) expect(await fails(db.psql(`begin; set local role ${role}; select public.hosting_workspace_open('${request}', 'w1'); commit;`)), role).toMatch(/permission denied/);
  });

  it("works while the owner of the project is away: nothing in it asks for the owner or their computer", async () => {
    await db.psql(`delete from public.team_members where user_id = '${A}'`);
    const o = await open();
    expect(Object.keys(manifest(o))).toEqual(["index.html", "src/server.js"]);
  });

  describe("the hosting worker's own read of the stored contents", () => {
    const registered = async () => {
      await db.psql(`select public.admin_hosting_worker_register('w1', '${WORKER_USER}', 1)`).catch(() => undefined);
    };
    const asWorker = (sql: string, worker = "w1") => db.psql(`begin; set local role hosting_worker; select set_config('request.jwt.claims', '${JSON.stringify({ sub: WORKER_USER, role: "hosting_worker", worker_id: worker })}', true); ${sql}; commit;`).then(lastLine);
    const object = (text = "<h1>padel</h1>") => `${S}/blobs/${sha(text)}`;
    const readable = async (name: string) => Number(await asWorker(`select count(*) from storage.objects where bucket_id = 'workspaces' and name = '${name}'`));

    it("reads a stored content of the project it holds a deploy of, and no other object", async () => {
      await registered();
      expect(await readable(object())).toBe(1);
      // Another project's, another bucket's, and what is not a stored content at all.
      await db.psql(`insert into storage.objects (bucket_id, name) values ('workspaces', '${OTHER}/blobs/${sha("x")}'), ('workspaces', '${S}/not-a-blob'), ('workspaces', '${S}/blobs/short')`);
      expect(await readable(`${OTHER}/blobs/${sha("x")}`)).toBe(0);
      expect(await readable(`${S}/not-a-blob`)).toBe(0);
      // Of the five objects there are, only the two stored contents of this project are its to read.
      expect(Number(await asWorker("select count(*) from storage.objects"))).toBe(2);
    });

    it("stops being able to read when the deploy is over, when the lease ran out, and for any other worker", async () => {
      await registered();
      expect(await readable(object())).toBe(1);
      await db.psql(`update public.hosting_requests set lease_until = now() - interval '1 second' where id = '${request}'`);
      expect(await readable(object())).toBe(0);
      await db.psql(`update public.hosting_requests set lease_until = now() + interval '60 seconds', status = 'done' where id = '${request}'`);
      expect(await readable(object())).toBe(0);
      await db.psql(`update public.hosting_requests set status = 'running' where id = '${request}'`);
      expect(await readable(object())).toBe(1);
      expect(Number(await asWorker(`select count(*) from storage.objects where name = '${object()}'`, "w2").catch(() => "0"))).toBe(0);
    });

    it("cannot write, change or remove anything in Storage", async () => {
      await registered();
      for (const sql of [`insert into storage.objects (bucket_id, name) values ('workspaces', '${S}/blobs/${sha("new")}')`, "update storage.objects set name = name", "delete from storage.objects"]) {
        expect(await fails(asWorker(sql)), sql).toMatch(/permission denied|row-level security/);
      }
    });
  });

  it("can be taken out again, and put back", async () => {
    const fs = await import("node:fs");
    await db.psql(fs.readFileSync(path.resolve("supabase/deploy/rollback-20261222140000_hosting_workspace_managed.sql"), "utf8"));
    expect(lastLine(await db.psql("select to_regprocedure('public.hosting_workspace_open(uuid, text)') is null"))).toBe("t");
    await db.psql(fs.readFileSync(path.resolve("supabase/migrations/20261222140000_hosting_workspace_managed.sql"), "utf8"));
    expect((await open()).kind).toBe("managed");
  });

  it("leaves the Commercial worker's own function and policy for the project files alone, in both directions", async () => {
    const fs = await import("node:fs");
    const body = () => db.psql("select md5(pg_get_functiondef('private.hosting_worker_may_read(text)'::regprocedure))").then(lastLine);
    const before = await body();
    await db.psql(fs.readFileSync(path.resolve("supabase/deploy/rollback-20261222140000_hosting_workspace_managed.sql"), "utf8"));
    expect(await body()).toBe(before);
    expect(lastLine(await db.psql("select count(*) from pg_policy where polname = 'Cloud workers read hosted project files'"))).toBe("1");
    await db.psql(fs.readFileSync(path.resolve("supabase/migrations/20261222140000_hosting_workspace_managed.sql"), "utf8"));
    expect(await body()).toBe(before);
  });
});
