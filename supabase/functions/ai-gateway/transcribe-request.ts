// Durable request identity surrounds the token/format primitive. Never fall back to an in-memory claim.
import { chargeFor, type Database, type Reply } from "./core.ts";
import { handleTranscribe, holdMicros, parseTranscribe } from "./transcribe.ts";

type Deps = Parameters<typeof handleTranscribe>[2];
type Json = Record<string, unknown>;
type Rpc = (name: string, args: Json) => Promise<Json>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const error = (status: number, code: string, message: string): Reply => ({ status, body: { error: { code, type: "orqestra_error", message } } });
const pending = () => error(503, "transcribe_pending", "This recording is being recovered. Retry this recording shortly; it will not be sent twice.");
const replyOf = (value: Json): Reply | null => Number.isInteger(value.status) && value.body && typeof value.body === "object"
  ? { status: Number(value.status), body: value.body as Json } : null;

export async function handleTranscribeRequest(user: string, body: unknown, deps: Deps & { voiceRpc: Rpc }): Promise<Reply> {
  if (!deps.config.enabled || !deps.transcribe) return error(503, "transcribe_not_enabled", "Voice input is not switched on in Orqestra AI yet.");
  const id = (body as Json | null)?.request_id;
  if (typeof id !== "string" || !UUID.test(id)) return error(400, "invalid_request", "The recording needs a valid request identity.");
  const request = parseTranscribe(body);
  if ("error" in request) return error(400, "invalid_request", request.error);
  const validatedBody = { audio: (body as Json).audio, mime_type: request.mimeType, language: request.language, project_id: request.project };
  if (deps.signal?.aborted) return error(502, "transcribe_failed", "The request was cancelled before it was sent. Nothing was charged.");
  const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
  const audioHash = hex(await crypto.subtle.digest("SHA-256", request.audio));
  const project = deps.run?.projectId ?? request.project;
  const fingerprint = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([
    audioHash, request.mimeType, request.language, project, deps.run?.id ?? null,
  ]))));
  const cost = holdMicros(deps.transcribe.prices);
  let claim: Json;
  try {
    claim = await deps.voiceRpc("voice_request_begin", { p_user: user, p_id: id, p_fingerprint: fingerprint,
      p_model: deps.transcribe.model, p_project: project, p_micros: chargeFor(deps.config, cost), p_provider_micros: cost,
      p_run: deps.run?.id ?? null, p_run_cap: deps.run?.capMicros ?? null });
  } catch { return pending(); } // Missing candidate schema is fail-closed, before a provider call.
  if (claim.state === "conflict") return error(409, "request_payload_conflict", "This recording identity was already used for different content.");
  const cached = replyOf(claim);
  if (cached) return cached;
  if (claim.state === "refused") return error(402, String(claim.reason || "no_credits"), "Not enough Orqestra AI left to turn speech into text.");
  if (claim.state !== "claimed" || typeof claim.hold_id !== "string" || typeof claim.owner !== "string") return pending();
  const identity = { p_user: user, p_id: id, p_owner: claim.owner };
  let settlement: Json | null = null, markFailed = false;
  // The format/token primitive cannot settle independently: success is released only by the atomic finish RPC.
  const db: Database = {
    reserve: async () => ({ ok: true, hold_id: String(claim.hold_id) }),
    settle: async (_hold, outcome, usage, providerCost, charged, info) => {
      settlement = { outcome, usage, providerCost, charged, info };
      return { settled: true };
    },
  };
  const signal = deps.signal ? AbortSignal.any([deps.signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000);
  const reply = await handleTranscribe(user, validatedBody, { ...deps, db, signal, fetch: async (url, init) => {
    try {
      const sent = await deps.voiceRpc("voice_request_sent", identity);
      if (sent.sent !== true) throw new Error("claim not owned");
    } catch { markFailed = true; throw new Error("request pending"); }
    if (init.signal?.aborted) { markFailed = true; throw new Error("cancelled before send"); }
    return deps.fetch(url, init); // Exactly one owner can reach this line, including after process restart.
  } });
  let saved = settlement as Json | null;
  if (markFailed || (!saved && signal.aborted)) saved = { outcome: "cancelled", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    providerCost: 0, charged: 0, info: { estimated: false, status: null } }; // This owner never entered fetch.
  if (!saved || !("body" in reply)) return pending();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const done = await deps.voiceRpc("voice_request_finish", { ...identity, p_data: { ...saved, reply } });
      return replyOf(done) ?? pending();
    } catch { if (attempt < 2) await (deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms))))(200 * 4 ** attempt); }
  }
  return pending(); // A named durable request owns the hold; retry/lease recovery can close it without resending audio.
}
