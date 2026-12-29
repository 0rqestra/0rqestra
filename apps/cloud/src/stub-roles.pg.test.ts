// Roles belong to the whole database cluster, and vitest runs the test files at the same time. Checking first and then
// creating is not enough: two files can both find a role missing, and the second create fails. It failed like that on
// 2026-12-28: duplicate key value violates unique constraint "pg_authid_rolname_index".
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55432 npx vitest run apps/cloud/src/stub-roles.pg.test.ts

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const stub = fs.readFileSync(path.resolve("supabase/tests/local/stub.sql"), "utf8").replaceAll("\r\n", "\n");
const roleBlocks = (stub.match(/^do \$\$[\s\S]*?end \$\$;$/gm) ?? []).join("\n");
const roles = [...roleBlocks.matchAll(/create role (\w+) ([^;]+);/g)].map((m) => ({ name: m[1], options: m[2] }));

describe("database test roles", () => {
  it("keeps the attributes of the roles", () => {
    expect(roles.map((r) => `${r.name} ${r.options}`)).toEqual([
      "anon nologin",
      "authenticated nologin",
      "service_role nologin bypassrls",
      "cloud_worker nologin noinherit",
    ]);
  });

  // A migration or another test file that only checks before it creates can lose the same race. Such a role has to
  // exist before it gets there, which stub.sql sees to.
  it("leaves no role to be created without a handler", () => {
    const sources = [
      ...fs.readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).map((f) => path.join("supabase/migrations", f)),
      ...fs.readdirSync("apps/cloud/src").filter((f) => f.endsWith(".pg.test.ts") && f !== "stub-roles.pg.test.ts").map((f) => path.join("apps/cloud/src", f)),
    ];
    const made = roles.map((r) => r.name);
    const open = sources.flatMap((file) =>
      fs.readFileSync(file, "utf8").split("\n")
        .filter((line) => /\bcreate role \w+/i.test(line) && !/exception when duplicate_object or unique_violation/i.test(line))
        .map((line) => ({ file: path.basename(file), role: /\bcreate role (\w+)/i.exec(line)![1] }))
        .filter(({ role }) => !made.includes(role)),
    );
    expect(open).toEqual([]);
  });
});

describe.skipIf(!process.env.PG_BIN)("database test roles, two files at once", () => {
  // Another test file is half way through making `held`: its transaction has made the role and not committed, so
  // stub.sql cannot see it yet. The roles get names of their own here, as the real ones already exist.
  it.each(roles)("makes every role when another file is making $name", async (held) => {
    const harness = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as { psqlRunner(db: string): (sql: string) => Promise<string> };
    const psql = harness.psqlRunner("postgres");
    const suffix = `_race_${randomBytes(4).toString("hex")}`;
    const own = roles.reduce(
      (sql, r) => sql.replaceAll(`'${r.name}'`, `'${r.name}${suffix}'`).replace(new RegExp(`create role ${r.name}\\b`, "g"), `create role ${r.name}${suffix}`),
      roleBlocks,
    );
    const other = psql(`set application_name = '${suffix}'; begin; create role ${held.name}${suffix} ${held.options}; select pg_sleep(2); commit;`);
    try {
      for (let i = 0; (await psql(`select count(*) from pg_stat_activity where application_name = '${suffix}' and wait_event = 'PgSleep'`)) !== "1"; i++) {
        if (i > 100) throw new Error("the other session did not start");
        await new Promise((r) => setTimeout(r, 50));
      }
      await psql(own);
      await other;
      const found = await psql(`select rolname || ' ' || rolcanlogin || ' ' || rolinherit || ' ' || rolbypassrls from pg_roles where rolname like '%${suffix}' order by rolname`);
      expect(found.split("\n")).toEqual([
        `anon${suffix} false true false`,
        `authenticated${suffix} false true false`,
        `cloud_worker${suffix} false false false`,
        `service_role${suffix} false true true`,
      ]);
    } finally {
      await other.catch(() => {});
      await psql(roles.map((r) => `drop role if exists ${r.name}${suffix};`).join("\n"));
    }
  }, 30_000);
});
