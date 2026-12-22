// The scheduled voice recovery under a real pg_cron, local only. Needs a PostgreSQL started with
// shared_preload_libraries='pg_cron' and cron.database_name equal to ORQESTRA_PG_CRON_DB (the database this
// test creates and drops). Runs for about three minutes because pg_cron fires once a minute.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, pgConfigured, psqlRunner, USERS } from "../../tests/local/pg-harness.mjs";
import { configFrom } from "./core.ts";
import { transcribeConfig } from "./transcribe.ts";
import { handleTranscribeRequest } from "./transcribe-request.ts";

type Json = Record<string, unknown>;
const cronDb = process.env.ORQESTRA_PG_CRON_DB;
const env = (key: string) => ({ GATEWAY_ENABLED: "true", GATEWAY_TRANSCRIBE_ENABLED: "true", OPENAI_API_KEY: "synthetic-only" })[key];
const config = configFrom(env), transcribe = transcribeConfig(env, config.keys);
const wav = new Uint8Array(44 + 16000), v = new DataView(wav.buffer);
wav.set(new TextEncoder().encode("RIFF")); v.setUint32(4, wav.length - 8, true);
wav.set(new TextEncoder().encode("WAVEfmt "), 8); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
wav.set(new TextEncoder().encode("data"), 36); v.setUint32(40, 16000, true);
const literal = (x: unknown) => x == null ? "null" : typeof x === "number" || typeof x === "boolean" ? String(x)
  : `'${(typeof x === "object" ? JSON.stringify(x) : String(x)).replaceAll("'", "''")}'`;

describe.skipIf(!cronDb || !pgConfigured())("voice recovery scheduled by a real pg_cron", () => {
  let db: Awaited<ReturnType<typeof createDatabase>>;
  const started = new Date().toISOString();
  // pg_cron's launcher stays connected to its database, so only a forced drop removes it.
  const dropForced = () => psqlRunner("postgres")(`drop database if exists ${cronDb} with (force)`);
  beforeAll(async () => {
    await dropForced();
    db = await createDatabase(cronDb!);
    await db.psql("create extension if not exists pg_cron");
    await db.psql(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../proposed/20261220210000_voice_request_idempotency.sql"), "utf8"));
    await db.psql("update public.gateway_limits set monthly_cap_micros=1000000000,free_cap_micros=1000000000; update public.billing_plans set requests_per_minute=1000,max_open_requests=20 where id='free'");
  }, 120_000);
  afterAll(async () => {
    await db?.psql("select cron.unschedule(jobid) from cron.job where jobname='orqestra-voice-recovery'").catch(() => undefined);
    await db?.psql("drop extension if exists pg_cron").catch(() => undefined);
    await dropForced();
  });
  const rpc = async (name: string, args: Json) => {
    const sent = Object.entries(args).map(([key, value]) => `${key}=>${literal(value)}`).join(",");
    const out = await db.psql(`begin; set local role service_role; select public.${name}(${sent})::text; commit;`);
    return JSON.parse(out.split(/\r?\n/).filter(Boolean).at(-1)!) as Json;
  };
  const metrics = async (user: string, id: string) => JSON.parse(await db.psql(`select json_build_object(
    'state',max(r.state),'holds',count(h.id),'openHolds',count(h.id) filter(where h.settled_at is null),
    'usageRows',count(u.hold_id),'chargedMicros',coalesce(sum(u.charged_micros),0),'response',bool_or(r.response is not null))::text
    from private.voice_requests r left join public.gateway_holds h on h.id=r.hold_id left join public.ai_usage u on u.hold_id=h.id
    where r.user_id=${literal(user)} and r.request_id=${literal(id)}`));
  const charged = async (user: string) => Number(await db.psql(`select coalesce(sum(charged_micros),0) from public.ai_usage where user_id=${literal(user)}`));
  const runs = async () => Number(await db.psql(`select count(*) from cron.job_run_details d join cron.job j using (jobid)
    where j.jobname='orqestra-voice-recovery' and d.status='succeeded' and d.start_time > ${literal(started)}::timestamptz`));
  const waitForRun = async (after: number) => {
    for (let i = 0; i < 80; i++) { if (await runs() > after) return; await new Promise(r => setTimeout(r, 2000)); }
    throw new Error("pg_cron did not run the recovery job");
  };

  it("schedules exactly one job, recovers an abandoned claim, leaves an active one alone and clears old text", async () => {
    const jobs = await db.psql(`select jobname||' '||schedule||' '||database from cron.job`);
    expect(jobs).toBe(`orqestra-voice-recovery * * * * * ${cronDb}`);

    // A finished request whose cached transcript has expired.
    let providerCalls = 0;
    const done = randomUUID();
    const deps = { config, transcribe, sleep: async () => {},
      db: { reserve: async () => { throw new Error("must use atomic claim"); }, settle: async () => { throw new Error("must use atomic finish"); } },
      voiceRpc: rpc,
      fetch: async () => { providerCalls++; return { ok: true, status: 200, json: async () => ({ text: "Synthetic transcript", usage: {
        type: "tokens", input_tokens: 160, output_tokens: 12, input_token_details: { audio_tokens: 150, text_tokens: 10 } } }) }; },
    };
    const reply = await handleTranscribeRequest(USERS.a, { audio: Buffer.from(wav).toString("base64"), mime_type: "audio/wav", request_id: done }, deps);
    expect(reply.status, JSON.stringify(reply)).toBe(200);
    await db.psql(`update private.voice_requests set cache_until=now()-interval '1 second' where request_id=${literal(done)}`);
    // A: claimed, then the worker disappeared (deadline passed). B: claimed and still within its deadline.
    const abandoned = randomUUID(), active = randomUUID();
    for (const [account, id] of [[USERS.a, abandoned], [USERS.b, active]] as const) {
      await rpc("voice_request_begin", { p_user: account, p_id: id, p_fingerprint: "a".repeat(64),
        p_model: "gpt-4o-mini-transcribe", p_project: null, p_micros: 58000, p_provider_micros: 58000 });
    }
    await db.psql(`update private.voice_requests set deadline=now()-interval '1 second' where request_id=${literal(abandoned)}`);
    await db.psql(`update private.voice_requests set deadline=now()+interval '1 hour' where request_id=${literal(active)}`);

    const before = { a: await charged(USERS.a), b: await charged(USERS.b) };

    await waitForRun(0);
    expect(await metrics(USERS.a, abandoned)).toMatchObject({ state: "failed", holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 0 });
    expect(await metrics(USERS.b, active)).toMatchObject({ state: "reserved", holds: 1, openHolds: 1, usageRows: 0 });
    expect(await metrics(USERS.a, done)).toMatchObject({ state: "done", response: false });
    expect(providerCalls).toBe(1); // The scheduler never sends audio.

    // The next scheduled run changes no balance and charges nothing twice.
    const after = await runs();
    await waitForRun(after);
    expect({ a: await charged(USERS.a), b: await charged(USERS.b) }).toEqual(before);
    expect(await metrics(USERS.a, abandoned)).toMatchObject({ openHolds: 0, usageRows: 1, chargedMicros: 0 });
    expect(await metrics(USERS.b, active)).toMatchObject({ state: "reserved", openHolds: 1 });
  }, 300_000);
});
