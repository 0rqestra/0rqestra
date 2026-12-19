import { describe, expect, it } from "vitest";
import { configFrom, type Database } from "./core.ts";
import { handleTranscribe, holdMicros, MAX_AUDIO_BYTES, parseTranscribe, TRANSCRIBE_PRICES, transcribeConfig, transcribeMicros, usageOf, type TranscribeFetch } from "./transcribe.ts";

// No real requests and no real keys: a fake OpenAI answer and a fake database.
const ENV: Record<string, string> = { GATEWAY_ENABLED: "true", OPENAI_API_KEY: "test-o", GATEWAY_TRANSCRIBE_ENABLED: "true" };
const env = (over: Record<string, string> = {}) => (n: string) => ({ ...ENV, ...over })[n];
const config = configFrom(env());
const on = transcribeConfig(env(), config.keys);

// The first bytes of a WebM file (EBML header), then anything.
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...new Array(60).fill(7)]);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const ANSWER = { text: "  Fix the login bug on the settings page. ", usage: { type: "tokens", input_tokens: 160, output_tokens: 12, input_token_details: { audio_tokens: 150, text_tokens: 10 } } };

function fakes(answer: unknown = ANSWER, status = 200, opts: { refuse?: string; throws?: boolean } = {}) {
  const settled: { outcome: string; cost: number; charged: number; input: number }[] = [];
  const reserved: { provider: string; model: string; project: string | null; micros: number; run: unknown }[] = [];
  const sent: { url: string; auth: string; form: FormData }[] = [];
  const db: Database = {
    reserve: async (_u, provider, model, project, micros, _pm, _a, _t, run) => {
      reserved.push({ provider, model, project, micros, run: run ?? null });
      return opts.refuse ? { ok: false, reason: opts.refuse } : { ok: true, hold_id: "h1" };
    },
    settle: async (_h, outcome, usage, cost, charged) => { settled.push({ outcome, cost, charged, input: usage.input }); return { settled: true, balance_micros: 5 }; },
  };
  const fetch: TranscribeFetch = async (url, init) => {
    if (opts.throws) throw new Error("network down");
    sent.push({ url, auth: init.headers.authorization!, form: init.body });
    return { ok: status < 300, status, json: async () => answer };
  };
  return { db, fetch, settled, reserved, sent };
}

describe("voice input transcription", () => {
  it("is off unless switched on, with an OpenAI key and a model with known prices", () => {
    expect(transcribeConfig(env({ GATEWAY_TRANSCRIBE_ENABLED: "" }), config.keys)).toBeNull();
    expect(transcribeConfig(env(), {})).toBeNull();
    expect(transcribeConfig(env({ GATEWAY_TRANSCRIBE_MODEL: "whisper-unknown" }), config.keys)).toBeNull();
    expect(on).toEqual({ model: "gpt-4o-mini-transcribe", prices: TRANSCRIBE_PRICES["gpt-4o-mini-transcribe"] });
  });

  it("sends the audio to OpenAI, holds before, charges the real tokens after and returns the text", async () => {
    const f = fakes();
    const reply = await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm;codecs=opus", language: "sv", project_id: "p1" }, { config, db: f.db, fetch: f.fetch, transcribe: on });
    expect(reply).toMatchObject({ status: 200, body: { text: "Fix the login bug on the settings page.", model: "gpt-4o-mini-transcribe", balance_micros: 5 } });
    expect(f.sent[0]!.url).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect(f.sent[0]!.auth).toBe("Bearer test-o");
    const file = f.sent[0]!.form.get("file") as File;
    expect(file.name).toBe("voice.webm");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(WEBM);
    expect(f.sent[0]!.form.get("model")).toBe("gpt-4o-mini-transcribe");
    expect(f.sent[0]!.form.get("language")).toBe("sv");
    expect(f.reserved[0]).toMatchObject({ provider: "openai", model: "gpt-4o-mini-transcribe", project: "p1", micros: holdMicros(on!.prices) });
    const cost = Math.ceil(150 * 3 + 10 * 1.25 + 12 * 5);
    expect(f.settled[0]).toEqual({ outcome: "ok", cost, charged: cost, input: 160 });
    expect((reply as { body: { charged_micros: number } }).body.charged_micros).toBe(cost);
  });

  it("costs about USD 0.003 a minute, and the hold covers the longest recording", () => {
    expect(transcribeMicros(TRANSCRIBE_PRICES["gpt-4o-mini-transcribe"]!, { audio: 1000, text: 0, output: 0 })).toBe(3000);
    expect(holdMicros(TRANSCRIBE_PRICES["gpt-4o-mini-transcribe"]!)).toBeGreaterThan(transcribeMicros(TRANSCRIBE_PRICES["gpt-4o-mini-transcribe"]!, { audio: 2500, text: 50, output: 600 }));
  });

  it("a cloud run's transcription counts against that run and its project", async () => {
    const f = fakes();
    const run = { id: "11111111-2222-4333-8444-555555555555", capMicros: 200_000, projectId: "cloudproj" };
    await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm", project_id: "other" }, { config, db: f.db, fetch: f.fetch, transcribe: on, run });
    expect(f.reserved[0]).toMatchObject({ project: "cloudproj", run: { id: run.id, capMicros: 200_000 } });
  });

  it("refuses when off, and anything that is not audio, before holding or sending", async () => {
    const f = fakes();
    expect((await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: f.db, fetch: f.fetch, transcribe: null })).status).toBe(503);
    for (const body of [
      {},
      { audio: b64(WEBM), mime_type: "video/webm" },
      { audio: b64(WEBM), mime_type: "audio/ogg" },
      { audio: "not base64!", mime_type: "audio/webm" },
      { audio: b64(new TextEncoder().encode("<html>hello there, not audio</html>")), mime_type: "audio/webm" },
    ]) {
      expect((await handleTranscribe("u1", body, { config, db: f.db, fetch: f.fetch, transcribe: on })).status).toBe(400);
    }
    expect(f.reserved).toHaveLength(0);
    expect(f.sent).toHaveLength(0);
  });

  it("refuses a recording over the size limit", () => {
    const big = "A".repeat(Math.ceil((MAX_AUDIO_BYTES + 100) / 3) * 4);
    expect(parseTranscribe({ audio: big, mime_type: "audio/webm" })).toHaveProperty("error");
  });

  it("knows each audio format by its first bytes", () => {
    const ok = (mime: string, bytes: number[]) => !("error" in parseTranscribe({ audio: b64(new Uint8Array([...bytes, ...new Array(20).fill(0)])), mime_type: mime }));
    expect(ok("audio/ogg", [0x4f, 0x67, 0x67, 0x53])).toBe(true);
    expect(ok("audio/mp4", [0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70])).toBe(true);
    expect(ok("audio/wav", [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])).toBe(true);
    expect(ok("audio/mpeg", [0x49, 0x44, 0x33])).toBe(true);
    expect(ok("audio/mpeg", [0x00, 0x00])).toBe(false);
  });

  it("charges nothing when there are no credits or OpenAI refuses, and the hold when the answer is unclear", async () => {
    const broke = fakes(ANSWER, 200, { refuse: "no_credits" });
    expect((await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: broke.db, fetch: broke.fetch, transcribe: on })).status).toBe(402);
    expect(broke.sent).toHaveLength(0);

    const refused = fakes({ error: { message: "bad audio" } }, 400);
    expect((await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: refused.db, fetch: refused.fetch, transcribe: on })).status).toBe(502);
    expect(refused.settled[0]).toMatchObject({ outcome: "failed", charged: 0 });

    const down = fakes(ANSWER, 200, { throws: true });
    expect((await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: down.db, fetch: down.fetch, transcribe: on })).status).toBe(502);
    expect(down.settled[0]).toMatchObject({ outcome: "unknown", charged: 0 });

    const noUsage = fakes({ text: "hej" });
    const reply = await handleTranscribe("u1", { audio: b64(WEBM), mime_type: "audio/webm" }, { config, db: noUsage.db, fetch: noUsage.fetch, transcribe: on });
    expect(reply.status).toBe(200);
    expect(noUsage.settled[0]).toMatchObject({ outcome: "ok", cost: holdMicros(on!.prices) });
  });

  it("reads OpenAI's token counts, and only those", () => {
    expect(usageOf(ANSWER)).toEqual({ audio: 150, text: 10, output: 12 });
    expect(usageOf({ usage: { type: "tokens", input_tokens: 90, output_tokens: 4 } })).toEqual({ audio: 90, text: 0, output: 4 });
    expect(usageOf({ usage: { type: "duration", seconds: 12 } })).toBeNull();
    expect(usageOf({})).toBeNull();
  });
});
