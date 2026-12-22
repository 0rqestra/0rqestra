// Admins need a second factor (20261218120000_admin_aal2.sql), checked by the database itself, not by the admin panel.
// Calls the admin functions as PostgREST would: role authenticated, the user's id and the token's claims. Local only:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55432 node supabase/tests/local/admin-aal2.local.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabase, USERS } from "./pg-harness.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { psql, drop } = await createDatabase("orq_admin_aal2");
let failed = 0;
const check = (name, ok, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${detail}`}`); if (!ok) failed += 1; };

const ADMIN = USERS.a;
const USER = USERS.b;
await psql(`insert into private.admins (user_id) values ('${ADMIN}')`);

// One call as a signed-in user with these token claims. Returns { ok, out } or { ok: false, error }.
async function call(user, aal, sql) {
  const claims = JSON.stringify({ sub: user, role: "authenticated", ...(aal ? { aal } : {}) });
  try {
    const out = await psql(`begin; set local role authenticated; select set_config('request.jwt.claim.sub', '${user}', true); select set_config('request.jwt.claims', '${claims}', true); ${sql}; commit;`);
    return { ok: true, out: out.split(/\r?\n/).filter(Boolean).pop() };
  } catch (e) {
    return { ok: false, error: String(e.message) };
  }
}

const ADMIN_CALLS = [
  "select public.admin_overview(30)::text",
  "select public.admin_users(null, 10)::text",
  "select public.admin_cloud_costs(30)::text",
  "select public.admin_cloud_status()::text",
];
for (const sql of ADMIN_CALLS) {
  const name = /public\.(\w+)/.exec(sql)[1];
  const one = await call(ADMIN, "aal1", sql);
  check(`${name}: an admin with one factor (aal1) is refused`, !one.ok && /admin_needs_second_factor/.test(one.error), one.error ?? one.out);
  const none = await call(ADMIN, null, sql);
  check(`${name}: an admin whose token has no aal is refused`, !none.ok && /admin_needs_second_factor/.test(none.error), none.error ?? none.out);
  const two = await call(ADMIN, "aal2", sql);
  check(`${name}: an admin with two factors (aal2) is let in`, two.ok, two.error);
  const user = await call(USER, "aal2", sql);
  check(`${name}: a non-admin with two factors is still refused`, !user.ok && /not_admin/.test(user.error), user.error ?? user.out);
}

const s1 = await call(ADMIN, "aal1", "select public.admin_session()::text");
check("admin_session tells an admin with one factor what is missing", s1.ok && JSON.parse(s1.out).admin === true && JSON.parse(s1.out).aal === "aal1", s1.error ?? s1.out);
const s2 = await call(USER, "aal1", "select public.admin_session()::text");
check("admin_session says a regular user is not an admin", s2.ok && JSON.parse(s2.out).admin === false, s2.error ?? s2.out);
const anon = await psql("select has_function_privilege('anon', 'public.admin_session()', 'execute')");
check("admin_session cannot be called without signing in", anon === "f", anon);

// The SQL editor (postgres, no token) can still run the cloud operator functions, as before.
const editor = await psql("select public.admin_cloud_status()::text").then(() => true, (e) => e.message);
check("the SQL editor can still run admin_cloud_status", editor === true, editor);

// Rollback: one factor is enough again, and admin_session is gone. Then the migration applies again.
await psql(fs.readFileSync(path.join(root, "supabase/rollback/20261218120000_admin_aal2_rollback.sql"), "utf8"));
const back = await call(ADMIN, "aal1", ADMIN_CALLS[0]);
check("after the rollback an admin with one factor is let in again", back.ok, back.error);
check("the rollback removes admin_session", (await psql("select to_regprocedure('public.admin_session()') is null")) === "t");
await psql(fs.readFileSync(path.join(root, "supabase/migrations/20261218120000_admin_aal2.sql"), "utf8"));
const again = await call(ADMIN, "aal1", ADMIN_CALLS[0]);
check("the migration applies again after the rollback", !again.ok && /admin_needs_second_factor/.test(again.error), again.error ?? again.out);

await drop();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
