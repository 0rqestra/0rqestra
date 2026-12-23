// Guest chat limits (supabase/migrations/20261222220000_guest_chat.sql), against a real local Postgres.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, pgConfigured } from "../../tests/local/pg-harness.mjs";

type Json = Record<string, unknown>;

describe.skipIf(!pgConfigured())("guest chat limits, real local SQL", () => {
  let db: Awaited<ReturnType<typeof createDatabase>>;
  beforeAll(async () => {
    db = await createDatabase(`orq_guest_chat_${process.pid}`);
  }, 120_000);
  afterAll(async () => { await db?.drop(); });

  const call = async (sql: string, role = "service_role") => {
    const out = await db.psql(`begin; set local role ${role}; select (${sql})::text; commit;`);
    return JSON.parse(out.split(/\r?\n/).filter(Boolean).at(-1) ?? "null") as Json;
  };
  const start = () => call("public.guest_chat_start()");
  const reserve = (g: unknown, tokens: number) => call(`public.guest_chat_reserve('${g}', ${tokens})`);
  const settle = (g: unknown, reserved: number, used: number, failed = false) =>
    db.psql(`begin; set local role service_role; select public.guest_chat_settle('${g}', ${reserved}, ${used}, ${failed}); commit;`);
  const session = async (g: unknown) => JSON.parse(await db.psql(`select row_to_json(s)::text from private.guest_sessions s where id='${g}'`));

  it("gives a new guest three messages, then refuses", async () => {
    const s = await start();
    expect(s).toMatchObject({ ok: true, messages_left: 3 });
    for (const left of [2, 1, 0]) expect(await reserve(s.guest, 700)).toEqual({ ok: true, messages_left: left });
    expect(await reserve(s.guest, 700)).toEqual({ ok: false, reason: "guest_limit" });
  });

  it("refuses a message that would pass 6 000 tokens, counting what was reserved", async () => {
    const s = await start();
    expect(await reserve(s.guest, 5000)).toMatchObject({ ok: true });
    expect(await reserve(s.guest, 1001)).toEqual({ ok: false, reason: "guest_limit" });
    // The answer used less than reserved: the difference comes back.
    await settle(s.guest, 5000, 1200);
    expect(await session(s.guest)).toMatchObject({ messages: 1, tokens: 1200 });
    expect(await reserve(s.guest, 1001)).toMatchObject({ ok: true });
  });

  it("gives the message and the tokens back when the model call failed", async () => {
    const s = await start();
    await reserve(s.guest, 900);
    await settle(s.guest, 900, 0, true);
    expect(await session(s.guest)).toMatchObject({ messages: 0, tokens: 0 });
  });

  it("refuses an unknown, expired or invalid guest", async () => {
    expect(await reserve("00000000-0000-4000-8000-0000000000ff", 10)).toEqual({ ok: false, reason: "guest_expired" });
    const s = await start();
    await db.psql(`update private.guest_sessions set created_at = now() - interval '25 hours' where id='${s.guest}'`);
    expect(await reserve(s.guest, 10)).toEqual({ ok: false, reason: "guest_expired" });
    const t = await start();
    expect(await reserve(t.guest, 0)).toEqual({ ok: false, reason: "invalid" });
    expect(await reserve(t.guest, 100001)).toEqual({ ok: false, reason: "invalid" });
  });

  it("closes guest chat for everyone when the day's guest messages are used up", async () => {
    await db.psql(`update private.guest_limits set messages_per_day = (select messages from private.guest_days where day = (now() at time zone 'utc')::date) + 1`);
    const s = await start();
    expect(await reserve(s.guest, 10)).toMatchObject({ ok: true });
    expect(await reserve(s.guest, 10)).toEqual({ ok: false, reason: "guest_closed" });
    expect(await start()).toEqual({ ok: false, reason: "guest_closed" });
    await db.psql("update private.guest_limits set messages_per_day = 500");
  });

  it("stores no text and lets only the service role in", async () => {
    const columns = await db.psql(`select string_agg(table_name || '.' || column_name, ',' order by table_name, column_name)
      from information_schema.columns where table_schema='private' and table_name like 'guest_%'`);
    expect(columns.split(",").filter((c) => !/\.(id|created_at|messages|tokens|day|guests|messages_per_guest|tokens_per_guest|messages_per_day)$/.test(c))).toEqual([]);
    for (const role of ["anon", "authenticated"]) {
      await expect(call("public.guest_chat_start()", role)).rejects.toThrow(/permission denied/);
      await expect(db.psql(`begin; set local role ${role}; select count(*) from private.guest_sessions; commit;`)).rejects.toThrow(/permission denied/);
    }
  });
});
