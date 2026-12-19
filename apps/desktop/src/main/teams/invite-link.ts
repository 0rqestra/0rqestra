// The address of an invite link, and reading one back. A link is the invite code in the part after "#", which a browser
// never sends to a server (so it stays out of server logs and Referer headers): https://<web address>/app/#join=<code>.
// The code is the same 24 hex digits as an email code invitation (6-6-6-6), redeemed with the same call.

const CODE = /[0-9A-Fa-f]{6}-[0-9A-Fa-f]{6}-[0-9A-Fa-f]{6}-[0-9A-Fa-f]{6}|[0-9A-Fa-f]{24}/;

// Where the web app lives, from ORQESTRA_WEB_URL or the "webUrl" of teams-config.json; only the address of the site (https, or
// http on this computer). null: the app does not know one, so it offers the code itself.
export function inviteLinkBase(raw: unknown): string | null {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text || !URL.canParse(text)) return null;
  const url = new URL(text);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password) return null;
  return url.origin;
}

export function buildInviteLink(base: string | null, code: string): string | null {
  return base ? `${base}/app/#join=${encodeURIComponent(code.replace(/[^0-9A-Fa-f-]/g, ""))}` : null;
}

// The code in a pasted link, or in pasted code text. null when there is none.
export function parseInviteLink(raw: unknown): string | null {
  const text = typeof raw === "string" ? raw.trim().slice(0, 500) : "";
  const hash = /#join=([^\s&]+)/.exec(text)?.[1];
  const found = CODE.exec(hash ? decodeURIComponent(hash) : text);
  return found ? found[0].toUpperCase() : null;
}
