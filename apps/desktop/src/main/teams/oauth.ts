// Sign-in with another account (Google) through Supabase Auth, with PKCE: the code that comes back in the address is
// worth nothing without the verifier this window kept, so a code from someone else (a link, another tab) signs no
// one in. Off unless the operator turns it on (ORQESTRA_GOOGLE_SIGN_IN=1 on the web server) and the provider is set up
// in Supabase; only the web app uses it for now (the desktop app needs the system browser and a callback first).
export const OAUTH_PROVIDERS = ["google"] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];
// A sign-in that was started this long ago is not finished any more.
export const OAUTH_TTL_MS = 10 * 60 * 1000;

export interface PendingOAuth { verifier: string; at: number }
// Where the verifier waits while the person is at Google (the web app: this tab's sessionStorage). take() removes it.
export interface OAuthStore { save(p: PendingOAuth): void; take(): PendingOAuth | null }
export interface OAuthWiring { providers: OAuthProvider[]; redirectTo: () => string; store: OAuthStore }

export const isOAuthProvider = (v: unknown): v is OAuthProvider => typeof v === "string" && (OAUTH_PROVIDERS as readonly string[]).includes(v);

export function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function newVerifier(random: (n: number) => Uint8Array = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))): string {
  return base64url(random(32));
}

export async function challengeOf(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

export function authorizeUrl(backendUrl: string, provider: OAuthProvider, redirectTo: string, challenge: string): string {
  const q = new URLSearchParams({ provider, redirect_to: redirectTo, code_challenge: challenge, code_challenge_method: "s256" });
  return `${backendUrl.replace(/\/+$/, "")}/auth/v1/authorize?${q}`;
}

// What came back in the address after the provider: a code, an error (cancelled, refused), or nothing.
export type OAuthReturn = { code: string } | { error: string };
export function oauthReturn(href: string): OAuthReturn | null {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const code = url.searchParams.get("code");
  const error = url.searchParams.get("error") ?? hash.get("error");
  if (code && /^[A-Za-z0-9._~-]{8,512}$/.test(code)) return { code };
  if (error) return { error: (url.searchParams.get("error_description") ?? hash.get("error_description") ?? error).slice(0, 200) };
  return null;
}

// The address without what the provider added, so a reload or a shared link does not carry it.
export function withoutOAuth(href: string): string {
  const url = new URL(href);
  for (const k of ["code", "error", "error_code", "error_description", "state"]) url.searchParams.delete(k);
  if (/(^|&|#)(error|access_token)=/.test(url.hash)) url.hash = "";
  return url.toString();
}

// The web app's redirect: always the app on this very origin, never an address from the page or the link.
export function appRedirect(origin: string): string {
  const u = new URL(origin);
  if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") throw new Error("Sign-in with Google needs https.");
  return `${u.origin}/app/`;
}
