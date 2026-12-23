import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { configFrom } from "./core.ts";
import { transcribeConfig } from "./transcribe.ts";
import { handleTranscribeRequest } from "./transcribe-request.ts";

type Json = Record<string, unknown>;
const user = "11111111-2222-4333-8444-555555555555";
const env = (key: string) => ({ GATEWAY_ENABLED: "true", GATEWAY_TRANSCRIBE_ENABLED: "true", OPENAI_API_KEY: "synthetic-only" })[key];
const config = configFrom(env), transcribe = transcribeConfig(env, config.keys);
function request() {
  const audio = Buffer.alloc(46), v = new DataView(audio.buffer, audio.byteOffset, audio.length);
  audio.write("RIFF", 0); v.setUint32(4, 38, true); audio.write("WAVEfmt ", 8); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 16000, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); audio.write("data", 36); v.setUint32(40, 2, true);
  return { request_id: randomUUID(), audio: audio.toString("base64"), mime_type: "audio/wav" };
}
function fake(opts: { failBegin?: boolean; failFinish?: boolean; lostAck?: boolean; failSent?: boolean } = {}) {
  const rows = new Map<string, { fingerprint: unknown; owner: string; hold_id: string; sent: boolean; reply?: Json }>();
  const events: string[] = []; let providers = 0, finishes = 0, commits = 0;
  const deps = { config, transcribe, sleep: async () => {},
    db: { reserve: async () => { throw new Error("unsafe fallback reserve"); }, settle: async () => { throw new Error("unsafe fallback settle"); } },
    voiceRpc: async (name: string, args: Json): Promise<Json> => {
      events.push(name); const key = `${args.p_user}:${args.p_id}`;
      if (name === "voice_request_begin") {
        if (opts.failBegin) throw new Error("schema unavailable");
        const row = rows.get(key);
        if (row) return row.fingerprint !== args.p_fingerprint ? { state: "conflict" } : row.reply ?? { state: "pending" };
        const made = { fingerprint: args.p_fingerprint, owner: randomUUID(), hold_id: randomUUID(), sent: false };
        rows.set(key, made); return { state: "claimed", ...made };
      }
      const row = rows.get(key)!;
      if (name === "voice_request_sent") {
        row.sent = true; if (opts.failSent) throw new Error("lost sent ACK"); return { sent: true };
      }
      finishes++;
      if (opts.failFinish) throw new Error("database unavailable");
      if (!row.reply) { row.reply = (args.p_data as Json).reply as Json; commits++; }
      if (opts.lostAck && finishes === 1) throw new Error("lost commit ACK");
      return row.reply;
    },
    fetch: async () => { providers++; events.push("provider"); return { ok: true, status: 200, json: async () => ({ text: "Synthetic text", usage: {
      type: "tokens", input_tokens: 10, output_tokens: 1, input_token_details: { audio_tokens: 10, text_tokens: 0 },
    } }) }; },
  };
  return { deps, events, counts: () => ({ providers, finishes, commits }) };
}

describe("durable transcription request protocol", () => {
  it("claims and marks before one provider call, then replays simultaneous duplicates and lost replies", async () => {
    const f = fake(), body = request();
    const replies = await Promise.all([handleTranscribeRequest(user, body, f.deps), handleTranscribeRequest(user, body, f.deps)]);
    const done = replies.find(r => r.status === 200);
    expect(done).toBeDefined(); expect(await handleTranscribeRequest(user, body, f.deps)).toEqual(done);
    expect(f.counts()).toEqual({ providers: 1, finishes: 1, commits: 1 });
    expect(f.events.indexOf("voice_request_sent")).toBeLessThan(f.events.indexOf("provider"));
  });

  it("binds identity to semantic payload and authenticated account", async () => {
    const f = fake(), body = request(); await handleTranscribeRequest(user, body, f.deps);
    expect((await handleTranscribeRequest(user, { ...body, language: "sv" }, f.deps)).status).toBe(409);
    expect((await handleTranscribeRequest("other-account", body, f.deps)).status).toBe(200);
    expect(f.counts().providers).toBe(2);
  });

  it("does not fall back when identity/schema is absent or the feature is off", async () => {
    const f = fake({ failBegin: true });
    expect((await handleTranscribeRequest(user, { ...request(), request_id: "missing" }, f.deps)).status).toBe(400);
    expect((await handleTranscribeRequest(user, request(), f.deps)).status).toBe(503);
    expect((await handleTranscribeRequest(user, request(), { ...f.deps, transcribe: null })).status).toBe(503);
    expect(f.counts()).toEqual({ providers: 0, finishes: 0, commits: 0 });
  });

  it("returns the durable response after a lost finish ACK without settling again", async () => {
    const f = fake({ lostAck: true }); expect((await handleTranscribeRequest(user, request(), f.deps)).status).toBe(200);
    expect(f.counts()).toEqual({ providers: 1, finishes: 2, commits: 1 });
  });

  it("returns pending rather than unconfirmed success when every finish attempt fails", async () => {
    const f = fake({ failFinish: true }), body = request();
    expect((await handleTranscribeRequest(user, body, f.deps)).status).toBe(503);
    expect((await handleTranscribeRequest(user, body, f.deps)).status).toBe(503);
    expect(f.counts()).toEqual({ providers: 1, finishes: 3, commits: 0 });
  });

  it("never reaches the provider when the sent marker cannot be acknowledged", async () => {
    const f = fake({ failSent: true }); expect((await handleTranscribeRequest(user, request(), f.deps)).status).toBe(502);
    expect(f.counts()).toEqual({ providers: 0, finishes: 1, commits: 1 });
  });
});
