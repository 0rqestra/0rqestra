// supabase/migrations/20261229110000_syncable_path_git.sql against a real PostgreSQL with every migration applied (local only: CI has no
// PostgreSQL): git's own data is refused in every spelling, everything else is answered as before, the grants stay, and the
// rollback gives the earlier function back. The same names are tested in the apps (workspace-sync.test.ts). Run:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 node supabase/tests/local/syncable-path-git.local.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabase, pgConfigured, PROJECTS, rpcAs, USERS } from "./pg-harness.mjs";

if (!pgConfigured()) {
  console.log("skipped: set PG_BIN (and PG_PORT) to run against a local PostgreSQL");
  process.exit(0);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const FILE = "20261229110000_syncable_path_git.sql";
const run = (f) => db.psql(fs.readFileSync(path.join(root, f), "utf8"));
const DEF = `select md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text, '') from pg_proc p where p.oid = 'private.is_syncable_path(text)'::regprocedure`;
let before = "";
const db = await createDatabase(`orq_gitpath_${process.pid}`, async (f, psql) => { if (f === FILE) before = await psql(DEF); });
let failed = 0;
const check = (name, ok, got = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` (${got})`}`); if (!ok) failed += 1; };
const text = (p) => `'${p.replace(/'/g, "''")}'`;
const ok = async (p) => (await db.psql(`select private.is_syncable_path(${text(p)})`)) === "t";

const GIT = [".git/config", ".GIT/hooks/pre-commit", "sub/.Git/config", "sub/.git", ".GIT", ".git./config", ".git /config", "lib/.git. .", "git~1/config", "GIT~1", "lib/Git~2/config", ".g\u200cit/config", ".git\u200d/config"];
const FINE = [".gitignore", ".gitattributes", "sub/.gitkeep", ".github/workflows/ci.yml", "git/readme.md", "docs/git.md", "git~x/a.txt", "my.git/readme.md", "src/åäö fil.md", ".env.example"];
const REFUSED_BEFORE = [".env", "keys/a.pem", "node_modules/x/i.js", ".ssh/config", "../x", "a/x~", ".orqestra/x"];

try {
  const after = await db.psql(DEF);
  check("the migration changed the function and kept its grants", before && after !== before && after.split(" ")[1] === before.split(" ")[1], after);
  for (const p of GIT) check(`refuses ${JSON.stringify(p)}`, !(await ok(p)));
  for (const p of FINE) check(`takes ${JSON.stringify(p)}`, await ok(p));
  for (const p of REFUSED_BEFORE) check(`still refuses ${JSON.stringify(p)}`, !(await ok(p)));

  // Through the functions the app calls.
  const P = PROJECTS.p1;
  const ann = rpcAs(db.psql, USERS.a);
  await ann("set_project_workspace", { p_project_id: P, p_kind: "managed", p_quota_bytes: 4 * 1024 * 1024 });
  const sha = crypto.createHash("sha256").update("x").digest("hex");
  await ann("begin_workspace_upload", { p_project_id: P, p_sha256: sha, p_size: 1 });
  await db.psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${USERS.a}', true); insert into storage.objects (bucket_id, name) values ('workspaces', '${P}/blobs/${sha}'); commit;`);
  const put = (p, base = null) => ann("sync_put_file", { p_project_id: P, p_op_id: crypto.randomUUID(), p_path: p, p_base: base, p_sha256: sha });
  const refused = (work) => work.then(() => "allowed", (e) => (String(e.message).includes("workspace_path_not_syncable") ? "" : String(e.message)));
  check("an ordinary file is stored", (await put("app.js")).ok === true);
  for (const p of [".GIT", "sub/.git", "git~1/config"]) {
    const w = await refused(put(p));
    check(`sync_put_file refuses ${p}`, w === "", w);
    const r = await refused(ann("sync_rename_file", { p_project_id: P, p_op_id: crypto.randomUUID(), p_from: "app.js", p_to: p, p_base: sha }));
    check(`sync_rename_file refuses ${p} as the target`, r === "", r);
  }

  // A row from before the migration stays, and can still be removed by a person's app.
  await db.psql(`update public.workspace_files set path = 'sub/.git' where project_id = '${P}' and path = 'app.js'`);
  const gone = await ann("sync_delete_file", { p_project_id: P, p_op_id: crypto.randomUUID(), p_path: "sub/.git", p_base: sha });
  check("a file stored under such a name earlier can still be removed", gone.ok === true, JSON.stringify(gone));

  await run(`supabase/deploy/rollback-${FILE}`);
  await run(`supabase/deploy/rollback-${FILE}`);
  check("the rollback (twice) gives the earlier function and grants back", (await db.psql(DEF)) === before);
  await run(`supabase/migrations/${FILE}`);
  await run(`supabase/migrations/${FILE}`);
  check("the migration can be applied again after a rollback, and twice", (await db.psql(DEF)) === after);
} catch (error) {
  check("ran to the end", false, String(error?.message ?? error).slice(0, 900));
} finally {
  await db.drop();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
