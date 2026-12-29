// Conditional writes of project files (supabase/migrations/20261229100000_cloud_file_conditional_write.sql) in a real PostgreSQL with
// every migration: the statements the Storage API runs for an upload and a delete, also from two sessions at the same time.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run apps/cloud/src/project-files-write.pg.test.ts
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
let db: { psql: Psql; drop: () => Promise<string> };
const enabled = Boolean(process.env.PG_BIN);

let n = 0;
const about = (expect: string, more: object = {}) => ({ orq_expect: expect, orq_write: `w${++n}`, ...more });
const upload = (name: string, tag: string, meta: object | null, bucket = "cloud-projects") =>
  `insert into storage.objects (bucket_id, name, metadata, user_metadata) values ('${bucket}', '${name}', '{"eTag":"\\"${tag}\\""}', ${meta ? `'${JSON.stringify(meta)}'` : "null"})
   on conflict (bucket_id, name) do update set metadata = excluded.metadata, user_metadata = excluded.user_metadata;`;
const tag = async (name: string) => (await db.psql(`select metadata ->> 'eTag' from storage.objects where name = '${name}'`)).replaceAll('"', "");
const result = (p: Promise<string>) => p.then(() => "saved", (e: Error) => (/cloud_file_changed/.test(e.message) ? "refused" : e.message));
const remove = (name: string) => db.psql(`begin; set local role cloud_worker; delete from storage.objects where bucket_id = 'cloud-projects' and name = '${name}' returning name; commit;`);

describe.skipIf(!enabled)("conditional project file writes in PostgreSQL", () => {
  beforeAll(async () => {
    const h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as { createDatabase(name: string): Promise<typeof db> };
    db = await h.createDatabase("orqestra_cloud_file_write_test");
  }, 120_000);
  afterAll(async () => { await db?.drop(); });
  beforeEach(async () => { await db.psql("delete from storage.objects;"); });

  it("saves a new file only where there is none, and a change only over the version it names", async () => {
    expect(await result(db.psql(upload("u/p/a", "v1", about("none"))))).toBe("saved");
    expect(await result(db.psql(upload("u/p/a", "x", about("none"))))).toBe("refused");
    expect(await result(db.psql(upload("u/p/a", "v2", about("v1"))))).toBe("saved");
    expect(await result(db.psql(upload("u/p/a", "x", about("v1"))))).toBe("refused");
    expect(await tag("u/p/a")).toBe("v2");
    // Named a version, but the file was removed meanwhile.
    expect(await result(db.psql(upload("u/p/b", "x", about("v1"))))).toBe("refused");
    expect(await tag("u/p/b")).toBe("");
  });

  it("leaves other writes, later updates of the same row and other buckets alone", async () => {
    await db.psql("insert into storage.buckets (id, name) values ('other', 'other') on conflict do nothing;");
    await db.psql(upload("u/p/a", "v1", about("none")));
    await db.psql("update storage.objects set name = 'u/p/moved' where name = 'u/p/a';");
    await db.psql(upload("u/p/moved", "v2", null));
    expect(await tag("u/p/moved")).toBe("v2");
    expect(await result(db.psql(upload("u/p/a", "v1", about("v9"), "other")))).toBe("saved");
  });

  it("lets exactly one of two simultaneous writers win", async () => {
    await db.psql(upload("u/p/old", "v1", null));
    for (const [name, expected] of [["u/p/new", "none"], ["u/p/old", "v1"]] as const) {
      const first = db.psql(`begin; ${upload(name, "first", about(expected))} select pg_sleep(0.6); commit;`);
      await new Promise((r) => setTimeout(r, 250));
      const second = result(db.psql(upload(name, "second", about(expected))));
      expect([await result(first), await second]).toEqual(["saved", "refused"]);
      expect(await tag(name)).toBe("first");
    }
  });

  it("removes a project file only while the worker's mark is on it", async () => {
    await db.psql(upload("u/p/a", "v1", null) + upload("_runs/r/blob", "b", null));
    expect(await remove("u/p/a")).toBe("");
    await db.psql(upload("u/p/a", "v1", about("v1", { orq_remove: true })));
    // Somebody saves the file while the delete is under way.
    const save = db.psql(`begin; ${upload("u/p/a", "theirs", null)} select pg_sleep(0.6); commit;`);
    await new Promise((r) => setTimeout(r, 250));
    expect(await remove("u/p/a")).toBe("");
    await save;
    expect(await tag("u/p/a")).toBe("theirs");
    await db.psql(upload("u/p/a", "theirs", about("theirs", { orq_remove: true })));
    expect(await remove("u/p/a")).toBe("u/p/a");
    expect(await remove("_runs/r/blob")).toBe("_runs/r/blob");
  });

  it("forgets the mark when the content changes without new metadata", async () => {
    await db.psql(upload("u/p/a", "v1", about("none")));
    await db.psql(upload("u/p/a", "v1", about("v1", { orq_remove: true })));
    // An upload that leaves the object's metadata as it was.
    await db.psql(`update storage.objects set metadata = '{"eTag":"\\"v2\\""}' where name = 'u/p/a';`);
    expect(await remove("u/p/a")).toBe("");
    expect(await tag("u/p/a")).toBe("v2");
  });

  it("can be taken back and applied again", async () => {
    const run = (file: string) => db.psql(fs.readFileSync(path.resolve(file), "utf8"));
    await run("supabase/deploy/rollback-20261229100000_cloud_file_conditional_write.sql");
    await db.psql(upload("u/p/a", "v1", null));
    expect(await result(db.psql(upload("u/p/a", "v2", about("none"))))).toBe("saved");
    expect(await remove("u/p/a")).toBe("u/p/a");
    await run("supabase/migrations/20261229100000_cloud_file_conditional_write.sql");
    await run("supabase/migrations/20261229100000_cloud_file_conditional_write.sql");
    await db.psql(upload("u/p/a", "v1", null));
    expect(await result(db.psql(upload("u/p/a", "v2", about("none"))))).toBe("refused");
  });
});
