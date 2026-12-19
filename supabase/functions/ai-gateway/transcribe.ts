// Speech to text for voice input in the chat (POST …/ai-gateway/audio/transcriptions). The app records a short voice
// message (apps/desktop/src/ui/voice-input.mjs) and sends it here as base64; Orqestra sends it on to OpenAI's
// transcription API with its own key and returns the text. The person needs no key of their own, as in ChatGPT,
// Claude and Gemini.
//
// Nothing is stored: the audio is held in memory for this one request and is not logged or written anywhere. (OpenAI's
// own API data handling applies to what it receives.) Paid like any call: a hold before, sized for the longest
// allowed recording, then the real cost from OpenAI's token counts, from the person's Orqestra credits.
//
// Off until the operator sets GATEWAY_TRANSCRIBE_ENABLED=true (and OPENAI_API_KEY). GATEWAY_TRANSCRIBE_MODEL picks
// the model (default gpt-4o-mini-transcribe); only models with prices below can be used.
import { chargeFor, type Deps, type Reply, type Usage } from "./core.ts";

// USD per million tokens, as OpenAI lists them. Audio input is about 1,000 tokens a minute, so gpt-4o-mini-transcribe
// costs about USD 0.003 a minute.
export interface TranscribePrices { audio: number; text: number; output: number }
export const TRANSCRIBE_PRICES: Readonly<Record<string, TranscribePrices>> = {
  "gpt-4o-mini-transcribe": { audio: 3, text: 1.25, output: 5 },
  "gpt-4o-transcribe": { audio: 6, text: 2.5, output: 10 },
};

export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 150;
// Bounds for the hold: audio tokens for the longest recording, with room to spare, and the words spoken in it.
const AUDIO_TOKENS_PER_SECOND = 25;
const MAX_OUTPUT_TOKENS = 3000;
const TEXT_TOKENS_BOUND = 200;

export interface TranscribeConfig { model: string; prices: TranscribePrices }

export function transcribeConfig(env: (name: string) => string | undefined, keys: { openai?: string }): TranscribeConfig | null {
  if (env("GATEWAY_TRANSCRIBE_ENABLED") !== "true" || !keys.openai) return null;
  const model = (env("GATEWAY_TRANSCRIBE_MODEL") || "gpt-4o-mini-transcribe").trim();
  const prices = TRANSCRIBE_PRICES[model];
  return prices ? { model, prices } : null;
}

// Each container, its file name ending, and how its first bytes look, so only audio goes on to OpenAI.
const FORMATS: Readonly<Record<string, { ext: string; magic: (b: Uint8Array) => boolean }>> = {
  "audio/webm": { ext: "webm", magic: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
  "audio/ogg": { ext: "ogg", magic: (b) => ascii(b, 0, 4) === "OggS" },
  "audio/mp4": { ext: "mp4", magic: (b) => ascii(b, 4, 8) === "ftyp" },
  "audio/wav": { ext: "wav", magic: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WAVE" },
  "audio/mpeg": { ext: "mp3", magic: (b) => ascii(b, 0, 3) === "ID3" || (b[0] === 0xff && ((b[1] ?? 0) & 0xe0) === 0xe0) },
};
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
const LANGUAGE = /^[a-z]{2}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,80}$/;

function decode(b64: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length * 0.75 > MAX_AUDIO_BYTES + 3) return null;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export interface TranscribeRequest { audio: Uint8Array<ArrayBuffer>; mimeType: string; ext: string; language: string | null; project: string | null }

export function parseTranscribe(body: unknown): TranscribeRequest | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const mimeType = typeof b.mime_type === "string" ? b.mime_type.split(";")[0]!.trim().toLowerCase() : "";
  const format = FORMATS[mimeType];
  if (!format) return { error: "Send the recording as WebM, Ogg, MP4, WAV or MP3 audio." };
  const audio = typeof b.audio === "string" ? decode(b.audio) : null;
  if (!audio || audio.length < 16) return { error: `Send the recording as base64, at most ${MAX_AUDIO_BYTES / 1024 / 1024} MB.` };
  if (!format.magic(audio)) return { error: "The recording is not the audio format it says it is." };
  const language = typeof b.language === "string" && LANGUAGE.test(b.language) ? b.language : null;
  const project = typeof b.project_id === "string" && PROJECT.test(b.project_id) ? b.project_id : null;
  return { audio, mimeType, ext: format.ext, language, project };
}

// Micros (millionths of a USD) for OpenAI's token counts.
export function transcribeMicros(prices: TranscribePrices, usage: { audio: number; text: number; output: number }): number {
  return Math.ceil(usage.audio * prices.audio + usage.text * prices.text + usage.output * prices.output);
}

export function holdMicros(prices: TranscribePrices): number {
  return transcribeMicros(prices, { audio: MAX_AUDIO_SECONDS * AUDIO_TOKENS_PER_SECOND, text: TEXT_TOKENS_BOUND, output: MAX_OUTPUT_TOKENS });
}

// OpenAI's usage for token-billed models: { type: "tokens", input_tokens, output_tokens, input_token_details: { audio_tokens, text_tokens } }.
export function usageOf(json: Record<string, unknown>): { audio: number; text: number; output: number } | null {
  const u = json.usage as Record<string, unknown> | undefined;
  if (!u || u.type !== "tokens") return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  const details = (u.input_token_details ?? {}) as Record<string, unknown>;
  const input = n(u.input_tokens);
  const audio = n(details.audio_tokens) || input;
  return { audio, text: n(details.text_tokens), output: n(u.output_tokens) };
}

export type TranscribeFetch = (url: string, init: { method: string; headers: Record<string, string>; body: FormData; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const err = (status: number, code: string, message: string): Reply => ({ status, body: { error: { message, type: "orqestra_error", code } } });

export async function handleTranscribe(user: string, body: unknown, deps: Omit<Deps, "fetch"> & { transcribe: TranscribeConfig | null; fetch: TranscribeFetch }): Promise<Reply> {
  const { config, db, transcribe } = deps;
  if (!config.enabled || !transcribe) return err(503, "transcribe_not_enabled", "Voice input is not switched on in Orqestra AI yet.");
  const req = parseTranscribe(body);
  if ("error" in req) return err(400, "invalid_request", req.error);
  const run = deps.run ?? null;
  const project = run ? run.projectId : req.project;
  const most = holdMicros(transcribe.prices);
  const hold = await db.reserve(user, "openai", transcribe.model, project, chargeFor(config, most), most, null, null, run ? { id: run.id, capMicros: run.capMicros } : null);
  if (!hold.ok || !hold.hold_id) return err(402, hold.reason ?? "no_credits", "Not enough Orqestra AI left to turn speech into text.");
  const none: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const settle = (outcome: "ok" | "failed" | "unknown", usage: Usage, cost: number, status: number | null) =>
    db.settle(hold.hold_id!, outcome, usage, cost, outcome === "ok" ? Math.min(chargeFor(config, most), chargeFor(config, cost)) : 0, { estimated: false, status }).catch(() => null);

  const form = new FormData();
  form.append("file", new Blob([req.audio], { type: req.mimeType }), `voice.${req.ext}`);
  form.append("model", transcribe.model);
  form.append("response_format", "json");
  if (req.language) form.append("language", req.language);
  let res: Awaited<ReturnType<TranscribeFetch>>;
  try {
    res = await deps.fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { authorization: `Bearer ${config.keys.openai}` },
      body: form,
      ...(deps.signal ? { signal: deps.signal } : {}),
    });
  } catch {
    await settle("unknown", none, most, null);
    return err(502, "transcribe_failed", "The speech service could not be reached.");
  }
  if (!res.ok) {
    await settle(res.status < 500 ? "failed" : "unknown", none, res.status < 500 ? 0 : most, res.status);
    return err(502, "transcribe_failed", `The speech service failed (status ${res.status}).`);
  }
  let json: Record<string, unknown>;
  try { json = (await res.json()) as Record<string, unknown>; } catch { await settle("unknown", none, most, res.status); return err(502, "transcribe_failed", "The speech service's answer could not be read."); }
  const text = typeof json.text === "string" ? json.text.trim().slice(0, 20_000) : "";
  const usage = usageOf(json);
  // Without token counts the hold is what it may have cost.
  const cost = usage ? transcribeMicros(transcribe.prices, usage) : most;
  const settled = await settle("ok", usage ? { input: usage.audio + usage.text, output: usage.output, cacheRead: 0, cacheWrite: 0 } : none, cost, res.status);
  const charged = Math.min(chargeFor(config, most), chargeFor(config, cost));
  const balance = settled && typeof (settled as { balance_micros?: number }).balance_micros === "number" ? { balance_micros: (settled as { balance_micros: number }).balance_micros } : {};
  return { status: 200, body: { text, model: transcribe.model, charged_micros: charged, ...balance } };
}
