// Guest chat on orqestra.se (docs/gastlage-forslag.md): a visitor without an account gets a few short answers, only from
// Cloudflare Workers AI on the free plan, so it costs nothing. Cloudflare refuses with 429 when the day's free allowance is
// used up; then guest chat pauses. It never goes on to a paid model. The limits are kept by the database
// (supabase/migrations/20261222220000_guest_chat.sql); this file checks the request, Turnstile and the model call.

export type Env = (name: string) => string | undefined;
export type Turn = { role: "user" | "assistant"; content: string };
// timing: milliseconds per step of a start (Turnstile's siteverify, the database), sent back as a header so the first
// answer's wait can be measured in parts. Durations only, nothing about the visitor.
export type Answer = { status: number; body: Record<string, unknown>; timing?: Record<string, number> };
export type Deps = {
  fetch: typeof fetch;
  rpc: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  now?: () => number;
};

// Only free Workers AI models, tried in order when one is busy. The gateway's allowlist (ai-gateway/core.ts) has the same ids.
// Mistral Small first: it answers without thinking aloud first. GLM 4.7 Flash thinks in a few hundred tokens before it
// answers, and a one-line answer took 25–30 seconds on orqestra.se (22 December; Philip chose the new order).
export const GUEST_MODELS = ["@cf/mistralai/mistral-small-3.1-24b-instruct", "@cf/zai-org/glm-4.7-flash", "@cf/meta/llama-3.3-70b-instruct-fp8-fast"];
// Which of them answered, as the start page's tree names its AI boxes (apps/web/site/start.mjs: TREE_MODELS).
export const GUEST_MODEL_BOX: Record<string, string> = { [GUEST_MODELS[0]]: "mistral", [GUEST_MODELS[1]]: "glm", [GUEST_MODELS[2]]: "llama" };
export const MAX_ANSWER_TOKENS = 600;
export const MAX_MESSAGE_CHARS = 2000;
export const MAX_TURNS = 6; // three questions and their answers
// Philip, 31 December 2026: a guest was told "Claude Ultra costs 200 SEK a month" (made up), to sign up "on orqestra.se"
// while already on it, and got Swedish and English in one answer. So the instructions give the few facts that are true,
// forbid the rest, and say where the visitor already is.
export const SYSTEM = "You are Orqestra's assistant on orqestra.se, talking with a visitor who has no account. Answer helpfully, clearly and briefly. "
  + "Language: answer only in the language of the visitor's latest message, and never mix two languages in one answer. "
  + "What is true about Orqestra: it is an app (for the desktop and in the browser) where one conversation drives a team of AI models: "
  + "a planner splits the work, builders make it and a reviewer checks it. Its plans are Free, Pro, Max and Business; "
  + "the prices are in the Pricing section of this page. "
  + "Never state a price, a plan, a discount, a date, a feature or a product that is not written here, for Orqestra or for any other "
  + "company: say you do not know and point to the Pricing section or to signing up. "
  + "The visitor is already on orqestra.se: never tell them to go to orqestra.se. To sign up they press Sign up for free on this page. "
  + "You cannot use tools, files, images or the web here. If the visitor wants a larger piece of work, say that signing up for free "
  + "gives them projects and a team of AI models. "
  // A guest asked for a game and got a page of HTML (Philip, 30 December 2026). Here they get what the team would build.
  + "Never write a whole program or long code here: for an app, game or website, say in a few sentences what Orqestra's team "
  + "would build and that signing up for free lets the team build it. Use short paragraphs or a short list.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export type Config = { enabled: boolean; turnstileSecret?: string; accountId?: string; token?: string; hostnames: string[] };

export function guestConfig(env: Env): Config {
  const accountId = env("CLOUDFLARE_ACCOUNT_ID")?.trim();
  return {
    enabled: env("GUEST_CHAT_ENABLED") === "true",
    turnstileSecret: env("TURNSTILE_SECRET_KEY") || undefined,
    accountId: accountId && /^[a-f0-9]{32}$/i.test(accountId) ? accountId : undefined,
    token: env("CLOUDFLARE_API_TOKEN") || undefined,
    hostnames: (env("GUEST_CHAT_HOSTNAMES") || "orqestra.se,app.orqestra.se").split(",").map((h) => h.trim()).filter(Boolean),
  };
}

const fail = (status: number, error: string, extra: Record<string, unknown> = {}): Answer => ({ status, body: { error, ...extra } });

// Rough and on the safe side: about three characters per token, plus the instructions and the answer's maximum.
export function reserveFor(turns: Turn[]): number {
  const chars = SYSTEM.length + turns.reduce((n, t) => n + t.content.length, 0);
  return Math.ceil(chars / 3) + 20 * turns.length + MAX_ANSWER_TOKENS;
}

export function parseTurns(value: unknown): Turn[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_TURNS) return null;
  const turns: Turn[] = [];
  for (const [i, t] of value.entries()) {
    if (!t || typeof t !== "object") return null;
    const { role, content } = t as Record<string, unknown>;
    // Strictly user, assistant, user, …, ending with the visitor's question.
    if (role !== (i % 2 === 0 ? "user" : "assistant") || typeof content !== "string") return null;
    const text = content.trim();
    if (!text || text.length > MAX_MESSAGE_CHARS) return null;
    turns.push({ role, content: text });
  }
  return turns.at(-1)!.role === "user" ? turns : null;
}

export async function verifyTurnstile(config: Config, token: unknown, deps: Deps): Promise<boolean> {
  if (!config.turnstileSecret || typeof token !== "string" || !token || token.length > 4096) return false;
  try {
    const form = new URLSearchParams({ secret: config.turnstileSecret, response: token });
    const r = await deps.fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
    const v = await r.json() as { success?: unknown; hostname?: unknown };
    return v.success === true && typeof v.hostname === "string" && config.hostnames.includes(v.hostname);
  } catch {
    return false;
  }
}

type ModelReply = { ok: true; text: string; used: number } | { ok: false; busy: boolean };

async function askModel(config: Config, model: string, turns: Turn[], deps: Deps): Promise<ModelReply> {
  try {
    const r = await deps.fetch(`https://api.cloudflare.com/client/v4/accounts/${config.accountId}/ai/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: MAX_ANSWER_TOKENS, stream: false, messages: [{ role: "system", content: SYSTEM }, ...turns] }),
    });
    if (!r.ok) return { ok: false, busy: r.status === 429 || r.status >= 500 };
    const v = await r.json() as { choices?: { message?: { content?: unknown } }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
    const raw = v.choices?.[0]?.message?.content;
    // Some free models think aloud; only the answer is shown.
    const text = typeof raw === "string" ? raw.replace(/<think>[\s\S]*?<\/think>/g, "").trim() : "";
    if (!text) return { ok: false, busy: true };
    const p = Number(v.usage?.prompt_tokens), c = Number(v.usage?.completion_tokens);
    return { ok: true, text, used: Number.isFinite(p) && Number.isFinite(c) && p >= 0 && c >= 0 ? Math.ceil(p + c) : reserveFor(turns) };
  } catch {
    return { ok: false, busy: true };
  }
}

const LIMIT_STATUS: Record<string, number> = { guest_limit: 429, guest_closed: 503, guest_expired: 401, invalid: 400 };

export async function handleGuest(config: Config, input: unknown, deps: Deps): Promise<Answer> {
  if (!config.enabled || !config.turnstileSecret || !config.accountId || !config.token) return fail(503, "guest_off");
  const body = input && typeof input === "object" ? input as Record<string, unknown> : {};

  if (body.action === "start") {
    const now = deps.now ?? Date.now;
    const t0 = now();
    const human = await verifyTurnstile(config, body.turnstile, deps);
    const t1 = now();
    if (!human) return { ...fail(403, "guest_check_failed"), timing: { verify: t1 - t0 } };
    const s = await deps.rpc("guest_chat_start", {});
    const timing = { verify: t1 - t0, db: now() - t1 };
    if (!s?.ok) return { ...fail(LIMIT_STATUS[String(s?.reason)] ?? 503, String(s?.reason ?? "guest_busy")), timing };
    return { status: 200, body: { guest: s.guest, messages_left: s.messages_left }, timing };
  }

  if (body.action !== "chat") return fail(400, "invalid_request");
  if (typeof body.guest !== "string" || !UUID.test(body.guest)) return fail(401, "guest_expired");
  const turns = parseTurns(body.messages);
  if (!turns) return fail(400, "invalid_request");
  const reserved = reserveFor(turns);
  const held = await deps.rpc("guest_chat_reserve", { p_guest: body.guest, p_tokens: reserved });
  if (!held?.ok) return fail(LIMIT_STATUS[String(held?.reason)] ?? 503, String(held?.reason ?? "guest_busy"));
  for (const model of GUEST_MODELS) {
    const reply = await askModel(config, model, turns, deps);
    if (reply.ok) {
      await deps.rpc("guest_chat_settle", { p_guest: body.guest, p_reserved: reserved, p_used: reply.used, p_failed: false });
      return { status: 200, body: { reply: reply.text, messages_left: held.messages_left, model: GUEST_MODEL_BOX[model] } };
    }
    if (!reply.busy) break;
  }
  // Every free model refused or was busy: the message is given back, and nothing paid is ever tried.
  await deps.rpc("guest_chat_settle", { p_guest: body.guest, p_reserved: reserved, p_used: 0, p_failed: true });
  return fail(503, "guest_busy");
}
