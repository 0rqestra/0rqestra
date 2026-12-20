import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, pgConfigured, psqlRunner, USERS } from "../../tests/local/pg-harness.mjs";
import { configFrom } from "./core.ts";
import { transcribeConfig } from "./transcribe.ts";
import { handleTranscribeRequest } from "./transcribe-request.ts";

type Json = Record<string, unknown>;
const container = process.env.ORQESTRA_VOICE_PG_DOCKER;
const runner = (db: string) => container ? (sql: string, database = db) => new Promise<string>((resolve, reject) => {
  const child = spawn("docker", ["exec", "-i", container, "psql", "-U", "postgres", "-d", database, "-v", "ON_ERROR_STOP=1", "-q", "-At", "-f", "-"], { windowsHide: true });
  let out = "", err = "";
  child.stdout.on("data", d => out += d); child.stderr.on("data", d => err += d);
  child.on("error", reject); child.on("close", code => code === 0 ? resolve(out.trim()) : reject(new Error(err)));
  child.stdin.end(sql);
}) : psqlRunner(db);
const env = (key: string) => ({ GATEWAY_ENABLED: "true", GATEWAY_TRANSCRIBE_ENABLED: "true", OPENAI_API_KEY: "synthetic-only" })[key];
const config = configFrom(env), transcribe = transcribeConfig(env, config.keys);
const wav = new Uint8Array(44 + 16000), v = new DataView(wav.buffer);
wav.set(new TextEncoder().encode("RIFF")); v.setUint32(4, wav.length - 8, true);
wav.set(new TextEncoder().encode("WAVEfmt "), 8); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
wav.set(new TextEncoder().encode("data"), 36); v.setUint32(40, 16000, true);
const body = (id = randomUUID()) => ({ audio: Buffer.from(wav).toString("base64"), mime_type: "audio/wav", request_id: id });
const literal = (x: unknown) => x == null ? "null" : typeof x === "number" || typeof x === "boolean" ? String(x)
  : `'${(typeof x === "object" ? JSON.stringify(x) : String(x)).replaceAll("'", "''")}'`;

describe.skipIf(!container && !pgConfigured())("durable voice requests, real local SQL and synthetic provider", () => {
  let db: Awaited<ReturnType<typeof createDatabase>>;
  beforeAll(async () => {
    db = await createDatabase(`orq_voice_idempotency_${process.pid}`, undefined, runner);
    await db.psql(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../proposed/20261220210000_voice_request_idempotency.sql"), "utf8"));
    await db.psql("update public.gateway_limits set monthly_cap_micros=1000000000,free_cap_micros=1000000000; update public.billing_plans set requests_per_minute=1000,max_open_requests=20 where id='free'");
  }, 120_000);
  afterAll(async () => { await db?.drop(); });
  const rpc = async (name: string, args: Json) => {
    const sent = Object.entries(args).map(([key, value]) => `${key}=>${literal(value)}`).join(",");
    const out = await db.psql(`begin; set local role service_role; select public.${name}(${sent})::text; commit;`);
    return JSON.parse(out.split(/\r?\n/).filter(Boolean).at(-1)!) as Json;
  };
  const metrics = async (user: string, id: string) => JSON.parse(await db.psql(`select json_build_object(
    'holds',count(h.id),'openHolds',count(h.id) filter(where h.settled_at is null),
    'usageRows',count(u.hold_id),'chargedMicros',coalesce(sum(u.charged_micros),0))::text
    from private.voice_requests r join public.gateway_holds h on h.id=r.hold_id left join public.ai_usage u on u.hold_id=h.id
    where r.user_id=${literal(user)} and r.request_id=${literal(id)}`));
  const age = (id: string) => db.psql(`update private.voice_requests set deadline=now()-interval '1 second' where request_id=${literal(id)}`);
  function fake(opts: { failFinish?: number; loseAck?: boolean; loseBeginAck?: boolean; loseSentAck?: boolean; cancelAfterClaim?: AbortController; signal?: AbortSignal; duringFetch?: (signal?: AbortSignal) => Promise<void>; text?: string } = {}) {
    let providerCalls = 0, finishCalls = 0;
    const deps = { config, transcribe, signal: opts.signal, sleep: async () => {},
      db: { reserve: async () => { throw new Error("must use atomic claim"); }, settle: async () => { throw new Error("must use atomic finish"); } },
      voiceRpc: async (name: string, args: Json) => {
        if (name === "voice_request_finish" && ++finishCalls <= (opts.failFinish ?? 0)) throw new Error("synthetic database outage");
        const result = await rpc(name, args);
        if (name === "voice_request_begin" && opts.loseBeginAck) throw new Error("synthetic lost claim ACK");
        if (name === "voice_request_begin") opts.cancelAfterClaim?.abort();
        if (name === "voice_request_sent" && opts.loseSentAck) throw new Error("synthetic lost sent ACK");
        if (name === "voice_request_finish" && opts.loseAck && finishCalls === 1) throw new Error("synthetic lost finish ACK");
        return result;
      },
      fetch: async (_url: string, init: { signal?: AbortSignal }) => {
        providerCalls++; await opts.duringFetch?.(init.signal);
        return { ok: true, status: 200, json: async () => ({ text: opts.text ?? "Synthetic transcript", usage: {
          type: "tokens", input_tokens: 160, output_tokens: 12, input_token_details: { audio_tokens: 150, text_tokens: 10 },
        } }) };
      },
    };
    return { deps, providers: () => providerCalls, finishes: () => finishCalls };
  }

  it("serializes concurrent same-account duplicates and replays a lost reply across fresh handler instances", async () => {
    const request = body(), f = fake({ duringFetch: async () => { await new Promise(r => setTimeout(r, 100)); } });
    const replies = await Promise.all([handleTranscribeRequest(USERS.a, request, f.deps), handleTranscribeRequest(USERS.a, request, f.deps)]);
    expect(replies.some(r => r.status === 200)).toBe(true);
    expect(replies.every(r => r.status === 200 || r.status === 503)).toBe(true);
    const restart = fake(); // No process-local cache or shared JS state is needed.
    const replay = await handleTranscribeRequest(USERS.a, request, restart.deps);
    expect(replay).toEqual(replies.find(r => r.status === 200));
    expect(f.providers()).toBe(1); expect(restart.providers()).toBe(0);
    expect(await metrics(USERS.a, request.request_id)).toEqual({ holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 523 });
  });

  it("rejects payload changes but gives another authenticated account its own isolated identity", async () => {
    const request = body(), a = fake({ text: "Account A" }), b = fake({ text: "Account B" });
    await handleTranscribeRequest(USERS.a, request, a.deps);
    expect((await handleTranscribeRequest(USERS.a, { ...request, language: "sv" }, a.deps)).status).toBe(409);
    const differentAudio = Buffer.from(wav); differentAudio[44] = 1;
    expect((await handleTranscribeRequest(USERS.a, { ...request, audio: differentAudio.toString("base64") }, a.deps)).status).toBe(409);
    expect(await handleTranscribeRequest(USERS.b, request, b.deps)).toMatchObject({ status: 200, body: { text: "Account B" } });
    expect(a.providers()).toBe(1); expect(b.providers()).toBe(1);
    for (const account of [USERS.a, USERS.b]) expect(await metrics(account, request.request_id)).toEqual({ holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 523 });
  });

  it("settles once after a lost commit ACK or a temporary pre-commit failure", async () => {
    for (const opts of [{ loseAck: true }, { failFinish: 1 }]) {
      const request = body(), f = fake(opts);
      expect((await handleTranscribeRequest(USERS.a, request, f.deps)).status).toBe(200);
      expect(f.providers()).toBe(1); expect(f.finishes()).toBe(2);
      expect(await metrics(USERS.a, request.request_id)).toEqual({ holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 523 });
    }
  });

  it("never returns success for permanent finish failure and recovers without the client or another provider call", async () => {
    const request = body(), f = fake({ failFinish: 100 });
    expect((await handleTranscribeRequest(USERS.a, request, f.deps)).status).toBe(503);
    expect(f.providers()).toBe(1); expect(f.finishes()).toBe(3);
    expect((await metrics(USERS.a, request.request_id)).openHolds).toBe(1);
    await db.psql(`update public.gateway_holds set created_at=now()-interval '16 minutes' where id in
      (select hold_id from private.voice_requests where request_id=${literal(request.request_id)})`);
    await age(request.request_id); await rpc("voice_request_recover", {}); // The scheduled maintenance path, without audio/client.
    const next = fake();
    expect((await handleTranscribeRequest(USERS.a, request, next.deps)).status).toBe(502);
    expect(next.providers()).toBe(0);
    expect(await metrics(USERS.a, request.request_id)).toEqual({ holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 0 });
    expect(await db.psql(`select provider_cost_micros from public.ai_usage where hold_id in
      (select hold_id from private.voice_requests where request_id=${literal(request.request_id)})`)).toBe("58000");
  });

  it("releases a claim when the send marker's ACK is lost, without sending audio", async () => {
    const request = body(), f = fake({ loseSentAck: true });
    expect((await handleTranscribeRequest(USERS.a, request, f.deps)).status).toBe(502);
    expect(f.providers()).toBe(0);
    expect(await metrics(USERS.a, request.request_id)).toEqual({ holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 0 });
  });

  it("recovers a lost claim ACK and never resends an unknown provider result", async () => {
    const request = body(), lost = fake({ loseBeginAck: true }), retry = fake();
    expect((await handleTranscribeRequest(USERS.a, request, lost.deps)).status).toBe(503);
    expect((await handleTranscribeRequest(USERS.a, request, retry.deps)).status).toBe(503);
    expect(lost.providers() + retry.providers()).toBe(0);
    await age(request.request_id); await rpc("voice_request_recover", {});
    expect(await metrics(USERS.a, request.request_id)).toEqual({ holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 0 });
    const unknownReq = body(), unknown = fake({ duringFetch: async () => { throw new Error("provider reply lost"); } });
    expect((await handleTranscribeRequest(USERS.a, unknownReq, unknown.deps)).status).toBe(502);
    expect((await handleTranscribeRequest(USERS.a, unknownReq, retry.deps)).status).toBe(502);
    expect(unknown.providers()).toBe(1); expect(retry.providers()).toBe(0);
    expect(await metrics(USERS.a, unknownReq.request_id)).toEqual({ holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 0 });
  });

  it("handles cancellation before reserve and during the only provider attempt", async () => {
    const early = new AbortController(); early.abort(); const earlyReq = body(), before = fake({ signal: early.signal });
    expect((await handleTranscribeRequest(USERS.a, earlyReq, before.deps)).status).toBe(502);
    expect(await metrics(USERS.a, earlyReq.request_id)).toMatchObject({ holds: 0 }); expect(before.providers()).toBe(0);
    const claimed = new AbortController(), claimedReq = body(), after = fake({ signal: claimed.signal, cancelAfterClaim: claimed });
    expect((await handleTranscribeRequest(USERS.a, claimedReq, after.deps)).status).toBe(502); expect(after.providers()).toBe(0);
    expect(await metrics(USERS.a, claimedReq.request_id)).toEqual({ holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 0 });
    const stop = new AbortController(), request = body(); let started!: () => void;
    const ready = new Promise<void>(r => started = r);
    const mid = fake({ signal: stop.signal, duringFetch: signal => new Promise((_resolve, reject) => { signal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }); started(); }) });
    const running = handleTranscribeRequest(USERS.a, request, mid.deps); await ready; stop.abort();
    expect((await running).status).toBe(502); expect(mid.providers()).toBe(1);
    expect(await metrics(USERS.a, request.request_id)).toEqual({ holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 0 });
  });

  it("expires cached transcript text but retains the identity tombstone", async () => {
    const request = body(), f = fake(); await handleTranscribeRequest(USERS.a, request, f.deps);
    await db.psql(`update private.voice_requests set cache_until=now()-interval '1 second' where request_id=${literal(request.request_id)}`);
    await rpc("voice_request_recover", {});
    expect((await handleTranscribeRequest(USERS.a, request, f.deps)).status).toBe(410); expect(f.providers()).toBe(1);
    expect(await db.psql(`select response is null from private.voice_requests where request_id=${literal(request.request_id)}`)).toBe("t");
  });

  it("recovers abandoned pre-send claims for separate accounts without keeping cross-account locks", async () => {
    const ids = [randomUUID(), randomUUID()];
    for (const [i, account] of [USERS.a, USERS.b].entries()) {
      await rpc("voice_request_begin", { p_user: account, p_id: ids[i], p_fingerprint: "a".repeat(64),
        p_model: "gpt-4o-mini-transcribe", p_project: null, p_micros: 58000, p_provider_micros: 58000 });
      await age(ids[i]);
    }
    await rpc("voice_request_recover", {}); await rpc("voice_request_recover", {});
    for (const [i, account] of [USERS.a, USERS.b].entries()) {
      expect(await metrics(account, ids[i])).toEqual({ holds: 1, openHolds: 0, usageRows: 1, chargedMicros: 0 });
    }
  });

  it("does not grant anonymous or ordinary authenticated callers access to the request table or RPCs", async () => {
    for (const role of ["anon", "authenticated"]) {
      await expect(db.psql(`set role ${role}; select * from private.voice_requests`)).rejects.toThrow(/permission denied/);
      await expect(db.psql(`set role ${role}; select public.voice_request_recover()`)).rejects.toThrow(/permission denied/);
      expect(await db.psql(`select has_function_privilege('${role}','public.voice_request_begin(uuid,uuid,text,text,text,bigint,bigint,uuid,bigint)','execute')
        or has_function_privilege('${role}','public.voice_request_sent(uuid,uuid,uuid)','execute')
        or has_function_privilege('${role}','public.voice_request_finish(uuid,uuid,uuid,jsonb)','execute')`)).toBe("f");
    }
  });
});
