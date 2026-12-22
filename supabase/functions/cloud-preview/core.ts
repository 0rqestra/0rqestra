// The way into a cloud run's preview (apps/cloud/src/preview.ts). A preview lives on its own origin,
// <token>.<domain>, and only its owner may open it: this function checks that the signed-in person owns the run that
// made the preview, then signs a short grant the preview server turns into a cookie for that one origin. The signing
// key is shared only by this function and the worker; it is never in the app, a run or git.

/** The app's own domain (the worker refuses it too, apps/cloud/src/main.ts). */
export const APP_DOMAIN = "orqestra.se";

export interface PreviewConfig {
  domain: string;
  secret: string;
}

export function previewConfig(env: (name: string) => string | undefined): PreviewConfig | null {
  const domain = (env("ORQ_PREVIEW_DOMAIN") ?? "").trim();
  const secret = env("ORQ_PREVIEW_SECRET") ?? "";
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) || secret.length < 32) return null;
  // Previews run model-written code: never on the app's domain or under it (it could set cookies for the app).
  if (domain === APP_DOMAIN || domain.endsWith(`.${APP_DOMAIN}`)) return null;
  return { domain, secret };
}

const RUN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = /^[a-f0-9]{32}$/;
// The grant is short: it only has to last until the browser opens the link.
const GRANT_MS = 2 * 60_000;

async function hmac(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Same text as previewGrant in apps/cloud/src/preview.ts. The worker lets in whoever the grant names, so this is only
// made for the run's owner or for a member of its project (previewLink).
export async function grantFor(secret: string, token: string, userId: string, expiresAt: number): Promise<string> {
  return `${expiresAt}.${userId}.${await hmac(secret, `grant|${token}|${userId}|${expiresAt}`)}`;
}

export type PreviewAnswer = { status: 200; body: { url: string } } | { status: 400 | 403 | 404 | 503; body: { error: string } };

// `run` is the run's row, or null. `member`: the caller is in the project the run belongs to (index.ts checked it);
// without it only the run's owner gets a link.
// A page inside the project, as the worker lists it (relative, plain characters only).
const ENTRY = /^[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/;

export async function previewLink(config: PreviewConfig | null, input: unknown, userId: string, run: { user_id?: unknown; result?: unknown } | null, now = Date.now(), member = false): Promise<PreviewAnswer> {
  if (!config) return { status: 503, body: { error: "previews_not_configured" } };
  const i = (input ?? {}) as { run?: unknown; token?: unknown };
  if (typeof i.run !== "string" || !RUN.test(i.run) || typeof i.token !== "string" || !TOKEN.test(i.token)) return { status: 400, body: { error: "invalid_request" } };
  if (!run || (run.user_id !== userId && !member)) return { status: 404, body: { error: "unknown_run" } };
  const previews = (run.result as { previews?: unknown } | null)?.previews;
  const listed = Array.isArray(previews) ? (previews.find((p) => (p as { token?: unknown })?.token === i.token) as { entry?: unknown } | undefined) : undefined;
  if (!listed) return { status: 403, body: { error: "not_this_runs_preview" } };
  const expires = now + GRANT_MS;
  const grant = await grantFor(config.secret, i.token, userId, expires);
  // The preview's own page (web/index.html, say): the preview server goes on there after the grant.
  const entry = typeof listed.entry === "string" && ENTRY.test(listed.entry) && !listed.entry.split("/").includes("..") ? listed.entry : "";
  const next = entry ? `&next=${encodeURIComponent(`/${entry}`)}` : "";
  return { status: 200, body: { url: `https://${i.token}.${config.domain}/__orq/enter?g=${encodeURIComponent(grant)}${next}` } };
}
