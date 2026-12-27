// The proposal supabase/proposed/20261227100000_free_claim_survives_deletion.sql against a real PostgreSQL with every
// migration applied: a deleted account's address must not get Free's credits a second time.
//   PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=55433 npx vitest run supabase/functions/billing/free-claim-deletion.pg.test.ts
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type Psql = (sql: string) => Promise<string>;
interface Harness {
  createDatabase(db: string): Promise<{ psql: Psql; drop: () => Promise<string> }>;
  rpcAs(psql: Psql, user: string): (fn: string, args: Record<string, unknown>) => Promise<unknown>;
}

const enabled = Boolean(process.env.PG_BIN);
const PROPOSAL = path.resolve("supabase/proposed/20261227100000_free_claim_survives_deletion.sql");
const USD = 1_000_000;
let h: Harness;
let db: Awaited<ReturnType<Harness["createDatabase"]>>;

const one = async (sql: string) => (await db.psql(sql)).split(/\r?\n/).filter(Boolean).pop();
const signUp = async (email: string) => {
  const id = randomUUID();
  await db.psql(`insert into auth.users (id, email, email_confirmed_at) values ('${id}', '${email}', now())`);
  return id;
};
const billing = async (user: string) => (await h.rpcAs(db.psql, user)("my_ai_billing", {})) as Record<string, unknown>;
const deleteAccount = (user: string) => db.psql(`delete from auth.users where id = '${user}'`);

describe.skipIf(!enabled)("free credits after an account is deleted", () => {
  beforeAll(async () => {
    h = (await import(pathToFileURL(path.resolve("supabase/tests/local/pg-harness.mjs")).href)) as Harness;
    db = await h.createDatabase("orqestra_free_claim_deletion_test");
    await db.psql("update public.gateway_limits set free_claims_per_day = 200;");
  }, 120_000);
  afterAll(async () => {
    await db?.drop();
  });

  it("are given again to the same address today, and not with the proposal", async () => {
    // Today (the migrations on main): the claim goes with the account, so the address is free to claim again.
    const before = await signUp("eva.ek@gmail.com");
    expect((await billing(before)).balance_micros).toBe(1 * USD);
    await deleteAccount(before);
    const again = await signUp("eva.ek@gmail.com");
    expect((await billing(again)).balance_micros).toBe(1 * USD);

    await db.psql(fs.readFileSync(PROPOSAL, "utf8"));

    // With the proposal: the claim stays without its account, and a new account for the address gets nothing.
    const first = await signUp("bo.berg@gmail.com");
    expect((await billing(first)).balance_micros).toBe(1 * USD);
    await deleteAccount(first);
    expect(await one("select coalesce(user_id::text, 'none') from public.free_credit_claims where email_key = 'boberg@gmail.com'")).toBe("none");
    for (const email of ["bo.berg@gmail.com", "boberg+new@gmail.com"]) {
      const next = await signUp(email);
      expect(await billing(next)).toMatchObject({ balance_micros: 0, free_hold: "duplicate" });
    }
    // Other addresses are not affected.
    expect((await billing(await signUp("ny.person@gmail.com"))).balance_micros).toBe(1 * USD);
  });
});
