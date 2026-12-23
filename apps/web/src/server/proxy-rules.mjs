// Rules for the web server's forwarding to Supabase (server.mjs), kept apart so they can be tested.

// Only the parts of Supabase the app uses: sign-in, the database API, Edge Functions and file storage.
// Everything else (for example /auth/v1/admin, /pg, /graphql) is refused before it leaves this server.
// Multi-factor sign-in (the admin panel's second factor): enroll a TOTP factor, then a challenge and its code. Removing
// a factor is left to Supabase's Dashboard.
const FACTORS = /^\/auth\/v1\/factors(\/[0-9a-f-]{36}\/(challenge|verify))?(\?|$)/;
const ALLOWED = [/^\/auth\/v1\/(token|signup|otp|verify|recover|user|logout|resend|settings|health)(\/|$|\?)/, FACTORS, /^\/rest\/v1\//, /^\/functions\/v1\/[a-z0-9-]+(\/|$|\?)/, /^\/storage\/v1\/object\//];

export function allowedPath(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("..") || path.includes("\\") || /%2e|%2f|%5c/i.test(path)) return false;
  return ALLOWED.some((rule) => rule.test(path));
}

// Sign-in, sign-up and e-mail requests per client address. Behind one server, Supabase sees every visitor as one
// address, so its own limits would let one visitor use them up for all; this limit is per visitor.
// A second-factor code (factors) can be guessed like a password, so it counts towards the same limit.
export const SENSITIVE = /^\/auth\/v1\/(token|signup|otp|verify|recover|resend|factors)(\/|$|\?)/;

// Whether a request creates an account: a sign-up with a password, or a code sent with create_user.
export function createsAccount(path, body) {
  if (/^\/auth\/v1\/signup(\/|$|\?)/.test(path)) return true;
  if (!/^\/auth\/v1\/otp(\/|$|\?)/.test(path)) return false;
  try {
    return JSON.parse(Buffer.from(body ?? []).toString("utf8"))?.create_user === true;
  } catch {
    return false;
  }
}

export class RateLimit {
  constructor({ limit = 20, windowMs = 60_000, now = Date.now, max = 10_000 } = {}) {
    Object.assign(this, { limit, windowMs, now, max });
    this.hits = new Map();
  }
  allow(key) {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => t - at < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.hits.delete(key);
    this.hits.set(key, recent);
    if (this.hits.size > this.max) this.hits.delete(this.hits.keys().next().value);
    return true;
  }
}

// The visitor's address. Behind a proxy this server trusts (ORQESTRA_TRUST_PROXY=1), the last address that proxy
// added; otherwise the connection's own.
export function clientAddress(req, trustProxy) {
  if (trustProxy) {
    const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (forwarded.length) return forwarded[forwarded.length - 1];
  }
  return req.socket?.remoteAddress ?? "unknown";
}

// Guest chat on the start page (supabase/functions/guest-chat, docs/gastlage-forslag.md). The Edge Function sees this
// server, not the visitor, so the limits per network address are kept here: messages a minute and new guests a day.
// The limits per guest and for all guests together are kept by the database.
export const GUEST_PATH = /^\/functions\/v1\/guest-chat(\/|$|\?)/;

// Whether a guest-chat request starts a new guest (the body's action), as opposed to sending a message.
export function startsGuest(body) {
  try {
    return JSON.parse(Buffer.from(body ?? []).toString("utf8"))?.action === "start";
  } catch {
    return false;
  }
}

// The page's guest-chat settings: only when the server has it switched on and has the widget's public site key.
// Guest chat limits per network address (the server's own, before the database's 3 messages a guest and 500 a day).
// A school, office or café shares one address, so new guests a day is set by ORQESTRA_GUEST_NEW_PER_DAY (1-1000).
export function guestLimits(env) {
  const n = Math.floor(Number(env.ORQESTRA_GUEST_NEW_PER_DAY));
  return { perMinute: 5, newPerDay: Number.isFinite(n) && n >= 1 ? Math.min(n, 1000) : 20 };
}

export function guestSettings(env) {
  const siteKey = String(env.ORQESTRA_TURNSTILE_SITE_KEY ?? "").trim();
  return env.ORQESTRA_GUEST_CHAT === "1" && /^[0-9A-Za-z_-]{10,100}$/.test(siteKey) ? { siteKey } : null;
}
