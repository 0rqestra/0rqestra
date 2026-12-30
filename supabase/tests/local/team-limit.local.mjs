// supabase/migrations/20261230120000_team_limit.sql against a real PostgreSQL with every migration applied (local only):
// an account may own 100 teams and no more, the grants stay, and the rollback puts the limit of 20 back. Run:
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 node supabase/tests/local/team-limit.local.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDatabase, pgConfigured, rpcAs, USERS } from "./pg-harness.mjs";

if (!pgConfigured()) {
  console.log("skipped: set PG_BIN (and PG_PORT) to run against a local PostgreSQL");
  process.exit(0);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const FILE = "20261230120000_team_limit.sql";
const GRANTS = `select coalesce(p.proacl::text, '') from pg_proc p where p.oid = 'public.create_team(text)'::regprocedure`;
let before = "";
const db = await createDatabase(`orq_teamlimit_${process.pid}`, async (f, psql) => { if (f === FILE) before = await psql(GRANTS); });
let failed = 0;
const check = (name, ok, got = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` (${got})`}`); if (!ok) failed += 1; };

// Fills an account up to `total` teams, then asks the app's function for one more. create_team answers a bare id, which
// rpcAs cannot read as JSON, so what counts is the refusal and how many teams the account owns afterwards.
const oneMoreAt = async (user, total) => {
  const owned = async () => Number(await db.psql(`select count(*) from public.teams where owner_id = '${user}'`));
  await db.psql(`insert into public.teams (name, owner_id) select 'Filler', '${user}' from generate_series(1, ${total - (await owned())})`);
  const answer = await rpcAs(db.psql, user)("create_team", { p_name: "One more" }).then(() => "", (e) => String(e.message));
  return { refused: answer.includes("too_many_teams"), owned: await owned() };
};
const made = (r, total) => !r.refused && r.owned === total;
const refused = (r, total) => r.refused && r.owned === total;

try {
  check("the migration kept the grants", before !== "" && (await db.psql(GRANTS)) === before, before);
  const hundredth = await oneMoreAt(USERS.a, 99);
  check("the 100th team is made", made(hundredth, 100), JSON.stringify(hundredth));
  const next = await oneMoreAt(USERS.a, 100);
  check("the 101st is refused", refused(next, 100), JSON.stringify(next));

  await db.psql(fs.readFileSync(path.join(root, "supabase/rollback/20261230120000_team_limit_rollback.sql"), "utf8"));
  const twentieth = await oneMoreAt(USERS.x, 19);
  check("after the rollback the 20th team is made", made(twentieth, 20), JSON.stringify(twentieth));
  const over = await oneMoreAt(USERS.x, 20);
  check("after the rollback the 21st is refused", refused(over, 20), JSON.stringify(over));
} finally {
  await db.drop();
}
process.exit(failed ? 1 : 0);
