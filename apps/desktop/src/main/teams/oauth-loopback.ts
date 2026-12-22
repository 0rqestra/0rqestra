// Sign-in with Google in the desktop app (RFC 8252, "OAuth 2.0 for Native Apps"): the system browser opens Supabase's
// sign-in page, and the answer comes back to a one-time server on this computer's loopback address, never to a web
// page. The code is worth nothing without the PKCE verifier that stays in the main process (oauth.ts), so another
// program that reached the port first could not sign anyone in with it.
//
// Supabase's list of redirect URLs must hold each of LOOPBACK_PORTS exactly (docs/google-inloggning.md); no wildcard.
import http from "node:http";
import { OAUTH_TTL_MS, oauthReturn, type OAuthReturn } from "./oauth";

export const LOOPBACK_PORTS = [53682, 53683, 53684] as const;
export const CALLBACK_PATH = "/auth/callback";

export interface Loopback {
  redirectTo: string;
  // The code or the error, once; { error: "timeout" } when nothing came within the time, { error: "cancelled" } at close().
  result: Promise<OAuthReturn>;
  close(): void;
}

const PAGE = (title: string, text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px;color:#141414}</style></head><body><h1>${title}</h1><p>${text}</p></body></html>`;

function listen(server: http.Server, host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const failed = () => resolve(false);
    server.once("error", failed);
    server.listen(port, host, () => { server.off("error", failed); resolve(true); });
  });
}

export async function openLoopback(opts: { ports?: readonly number[]; host?: string; timeoutMs?: number } = {}): Promise<Loopback> {
  const host = opts.host ?? "127.0.0.1";
  let settle: (r: OAuthReturn) => void = () => {};
  const result = new Promise<OAuthReturn>((resolve) => { settle = resolve; });
  let done = false;
  let port = 0;
  const server = http.createServer((req, res) => {
    res.setHeader("connection", "close");
    const target = req.url ?? "/";
    // Only this exact address answers, and only once (a page from another site cannot use this server).
    if (done || req.method !== "GET" || (target !== CALLBACK_PATH && !target.startsWith(`${CALLBACK_PATH}?`)) || req.headers.host !== `${host}:${port}`) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }
    const back = oauthReturn(`http://${host}:${port}${target}`);
    if (!back) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end("Nothing to sign in with.");
      return;
    }
    const ok = "code" in back;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" })
      .end(ok ? PAGE("You can go back to Orqestra", "Sign-in finished in the browser. Orqestra completes it; you can close this tab.") : PAGE("Sign-in did not finish", "Nothing changed. Go back to Orqestra to try again."));
    finish(back);
  });
  const finish = (r: OAuthReturn) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    server.close();
    server.closeIdleConnections();
    settle(r);
  };
  for (const p of opts.ports ?? LOOPBACK_PORTS) {
    if (!(await listen(server, host, p))) continue;
    // Tests request port 0 so the OS reserves a free port atomically. Production uses the fixed allowlist.
    const bound = server.address();
    if (!bound || typeof bound === "string") {
      server.close();
      throw new Error("Missing TCP address for sign-in.");
    }
    port = bound.port;
    break;
  }
  if (!port) throw new Error("Sign-in with Google could not start: the ports it uses on this computer are busy. Close other sign-ins and try again.");
  // Declared after the server listens; finish() can only run once a request or close() has come, which is later.
  const timer = setTimeout(() => finish({ error: "timeout" }), opts.timeoutMs ?? OAUTH_TTL_MS);
  timer.unref?.();
  return { redirectTo: `http://${host}:${port}${CALLBACK_PATH}`, result, close: () => finish({ error: "cancelled" }) };
}

