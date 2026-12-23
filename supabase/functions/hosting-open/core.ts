// The way into a hosted project for a person who is let in (apps/cloud/src/hosting/gateway.ts). A hosted project lives on its own
// name, <name>.<domain>; this function checks, with the database's own answer (hosting_check), that the signed-in person may open
// it, and signs a short grant the gateway turns into a cookie for that one name. The signing key is shared only by this function
// and the worker; it is never in the app, a run or git.

export type UrlConfig = { mode: "domain"; domain: string } | { mode: "sslip"; ip: string };
export interface OpenConfig {
  secret: string;
  url: UrlConfig;
}

/** The app's own domain (the worker refuses it too, apps/cloud/src/hosting/routing.ts). */
export const APP_DOMAIN = "orqestra.se";
const DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROJECT = /^[A-Za-z0-9_-]{1,64}$/;

// Same rules as checkUrlConfig in routing.ts: hosted projects never run on the app's domain or under it.
export function urlProblem(cfg: UrlConfig): string | null {
  if (cfg.mode === "sslip") return IPV4.test(cfg.ip) ? null : "bad address";
  if (!DOMAIN.test(cfg.domain) || cfg.domain.length > 120) return "bad domain";
  if (cfg.domain === APP_DOMAIN || cfg.domain.endsWith(`.${APP_DOMAIN}`)) return "app domain";
  return null;
}

export function openConfig(env: (name: string) => string | undefined): OpenConfig | null {
  const secret = env("ORQ_HOSTING_SECRET") ?? "";
  const domain = (env("ORQ_HOSTING_DOMAIN") ?? "").trim().toLowerCase();
  const ip = (env("ORQ_HOSTING_SSLIP_IP") ?? "").trim();
  if (secret.length < 32 || (domain && ip) || (!domain && !ip)) return null;
  const url: UrlConfig = domain ? { mode: "domain", domain } : { mode: "sslip", ip };
  return urlProblem(url) ? null : { secret, url };
}

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256Hex = async (text: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
async function hmac(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text))));
}

// The worker's name for a hosted project: one per owner and project, valid as a project id (HostingService.keyOf).
export async function projectKey(owner: string, project: string): Promise<string> {
  return `${project.slice(0, 40)}_${(await sha256Hex(`${owner}/${project}`)).slice(0, 12)}`;
}

// The DNS label for a project key (labelFor in routing.ts): its name in lower case plus eight characters of a hash of the exact key.
export async function labelFor(key: string): Promise<string> {
  const slug = key.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  const h = (await sha256Hex(key)).slice(0, 8);
  return slug ? `${slug}-${h}` : `p-${h}`;
}

export async function hostFor(key: string, cfg: UrlConfig): Promise<string> {
  const problem = urlProblem(cfg);
  if (problem) throw new Error(problem);
  const label = await labelFor(key);
  return cfg.mode === "domain" ? `${label}.${cfg.domain}` : `${label}.${cfg.ip.replaceAll(".", "-")}.sslip.io`;
}

// Same text as hostingGrant in apps/cloud/src/hosting/gateway.ts.
export async function grantFor(secret: string, host: string, userId: string, expiresAt: number): Promise<string> {
  return `${expiresAt}.${userId}.${await hmac(secret, `hgrant|${host}|${userId}|${expiresAt}`)}`;
}

// The grant is short: it only has to last until the browser opens the link.
const GRANT_MS = 2 * 60_000;

export type OpenAnswer = { status: 200; body: { url: string } } | { status: 400 | 404 | 503; body: { error: string } };

// `check` is the database's hosting_check for this person; anything but a clear yes is the same answer, so nothing says whether
// a project exists.
export async function openLink(
  config: OpenConfig | null,
  input: unknown,
  userId: string,
  check: (q: { owner: string; project: string; user: string }) => Promise<{ allow?: unknown } | null>,
  now = Date.now(),
): Promise<OpenAnswer> {
  if (!config) return { status: 503, body: { error: "hosting_not_configured" } };
  const i = (input ?? {}) as { owner?: unknown; project?: unknown; next?: unknown };
  if (typeof i.owner !== "string" || !UUID.test(i.owner) || typeof i.project !== "string" || !PROJECT.test(i.project)) return { status: 400, body: { error: "invalid_request" } };
  let answer: { allow?: unknown } | null;
  try {
    answer = await check({ owner: i.owner, project: i.project, user: userId });
  } catch {
    answer = null;
  }
  if (answer?.allow !== true) return { status: 404, body: { error: "not_available" } };
  const host = await hostFor(await projectKey(i.owner, i.project), config.url);
  const grant = await grantFor(config.secret, host, userId, now + GRANT_MS);
  const next = typeof i.next === "string" && /^\/[A-Za-z0-9._~/-]{0,200}$/.test(i.next) && !i.next.startsWith("//") && !i.next.includes("..") ? i.next : "/";
  return { status: 200, body: { url: `https://${host}/__orq/enter?g=${encodeURIComponent(grant)}&next=${encodeURIComponent(next)}` } };
}
