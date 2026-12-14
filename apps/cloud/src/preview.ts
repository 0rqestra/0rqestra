import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { contentType, MAX_PREVIEW_BYTES, PREVIEW_HEADERS } from "../../desktop/src/main/preview/products";
import { safeRelativePath } from "../../desktop/src/main/team/plan";
import { inside } from "../../desktop/src/main/team/workspace";

// Previews of what a cloud run made, behind links that cannot be guessed and that run out:
// - files: a web page or report straight from the files (the same rules as the desktop app's preview: the page's own
//   files only, no other site, no forms, never through a link);
// - app: a server the run started in its container (npm run dev, python -m http.server), forwarded to while the run's
//   container is up. Only the worker can reach a container (each run's network is its own).
// With `origins` (production), every link is its own origin, https://<token>.<domain>/, so one preview can never read
// another's cookies or storage, nor the app's; and the link alone is not enough: the person who owns the run enters
// with a grant (previewGrant, made by Orqestra's backend for a signed-in person who owns the run, valid for minutes),
// which sets a cookie for that one origin only. Without `origins` (tests, a worker on one machine): paths on one port,
// /p/<token>/.

export type PreviewTarget = { kind: "files"; root: string } | { kind: "app"; host: string; port: number };

interface Link {
  target: PreviewTarget;
  expires: number;
  owner: string | null;
}

export interface PreviewOrigins {
  // The parent domain: links are <token>.<domain>.
  domain: string;
  // The key that grants and cookies are signed with (the backend has the same one; never in a run's container).
  secret: string;
}

const sign = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// A grant to enter one preview as its owner, until `expiresAt` (ms). Made by the backend after it checked the person.
export function previewGrant(secret: string, token: string, userId: string, expiresAt: number): string {
  return `${expiresAt}.${sign(secret, `grant|${token}|${userId}|${expiresAt}`)}`;
}

const COOKIE = "orq_preview";

const TOKEN = /^[a-f0-9]{32}$/;
// Request headers never passed on to a run's own server.
const DROP = new Set(["cookie", "authorization", "proxy-authorization", "x-forwarded-for", "forwarded"]);

export class PreviewServer {
  private readonly links = new Map<string, Link>();
  private server: http.Server | null = null;

  constructor(private readonly now: () => number = Date.now, private readonly origins: PreviewOrigins | null = null) {
    if (origins && (!/^[a-z0-9.-]{3,200}$/.test(origins.domain) || origins.secret.length < 32)) throw new Error("Invalid preview origins.");
  }

  // `owner`: the person who may open it (required with origins).
  link(target: PreviewTarget, ttlMs = 60 * 60_000, owner: string | null = null): string {
    if (this.origins && !owner) throw new Error("A preview on its own origin needs its owner.");
    const token = randomBytes(16).toString("hex");
    this.links.set(token, { target, expires: this.now() + ttlMs, owner });
    return token;
  }

  // Where the person opens a link.
  url(token: string, entry = ""): string {
    return this.origins ? `https://${token}.${this.origins.domain}/${entry}` : `/p/${token}/${entry}`;
  }

  revoke(token: string): void {
    this.links.delete(token);
  }

  // Ends every link to a run's container (when the run ends).
  revokeHost(host: string): void {
    for (const [t, l] of this.links) if (l.target.kind === "app" && l.target.host === host) this.links.delete(t);
  }

  async listen(host = "127.0.0.1", port = 0): Promise<number> {
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise<void>((r) => this.server!.listen(port, host, r));
    return (this.server.address() as { port: number }).port;
  }

  async close(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const fail = (status: number, text: string): void => void res.writeHead(status, { ...PREVIEW_HEADERS, "content-type": "text/plain; charset=utf-8" }).end(`${text}\n`);
    const url = new URL(req.url ?? "/", "http://preview");
    let token: string;
    let rest: string;
    if (this.origins) {
      // The token is the host's first label, and the host must be exactly <token>.<domain>.
      const host = String(req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "");
      const suffix = `.${this.origins.domain}`;
      if (!host.endsWith(suffix)) return fail(404, "Not found.");
      token = host.slice(0, -suffix.length);
      rest = url.pathname;
    } else {
      const m = url.pathname.match(/^\/p\/([^/]+)(\/.*)?$/);
      if (!m) return fail(404, "Not found.");
      token = m[1]!;
      rest = m[2] ?? "/";
    }
    if (!TOKEN.test(token)) return fail(404, "Not found.");
    const link = this.links.get(token);
    if (!link || link.expires < this.now()) {
      this.links.delete(token);
      return fail(404, "This preview has ended.");
    }
    if (this.origins) {
      const o = this.origins;
      if (rest === "/__orq/enter") {
        // The owner's grant becomes a cookie for this origin only; then on to the page.
        const g = url.searchParams.get("g") ?? "";
        const [exp, mac] = g.split(".");
        const expires = Number(exp);
        const next = url.searchParams.get("next") ?? "/";
        if (!link.owner || !mac || !Number.isFinite(expires) || expires < this.now() || expires > this.now() + 10 * 60_000 ||
          !same(mac, sign(o.secret, `grant|${token}|${link.owner}|${expires}`))) return fail(403, "This preview link is not yours, or it has run out. Open it again from Orqestra.");
        const until = Math.min(link.expires, this.now() + 8 * 60 * 60_000);
        const value = `${until}.${sign(o.secret, `cookie|${token}|${link.owner}|${until}`)}`;
        res.writeHead(303, {
          ...PREVIEW_HEADERS,
          location: /^\/[A-Za-z0-9._~\/-]*$/.test(next) && !next.startsWith("//") ? next : "/",
          // No Domain attribute: the cookie belongs to this one origin.
          "set-cookie": `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${Math.floor((until - this.now()) / 1000)}`,
        });
        return void res.end();
      }
      const cookie = String(req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? "";
      const [until, mac] = cookie.split(".");
      if (!link.owner || !mac || Number(until) < this.now() || !same(mac, sign(o.secret, `cookie|${token}|${link.owner}|${until}`))) {
        return fail(403, "Open this preview from Orqestra.");
      }
    }
    if (link.target.kind === "files") {
      if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "Read only.");
      let rel: string;
      try {
        rel = decodeURIComponent(rest).replace(/^\/+/, "");
      } catch {
        return fail(400, "Bad path.");
      }
      if (rel === "" || rel.endsWith("/")) rel += "index.html";
      if (!safeRelativePath(rel)) return fail(404, "Not a project file.");
      try {
        const file = inside(link.target.root, rel);
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size > MAX_PREVIEW_BYTES) return fail(404, "Not a project file.");
        res.writeHead(200, { ...PREVIEW_HEADERS, "content-type": contentType(rel), "content-length": st.size });
        if (req.method === "HEAD") return void res.end();
        fs.createReadStream(file).pipe(res);
      } catch {
        fail(404, "Not a project file.");
      }
      return;
    }
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!DROP.has(k)) headers[k] = v;
    headers.host = `${link.target.host}:${link.target.port}`;
    const up = http.request({ host: link.target.host, port: link.target.port, method: req.method, path: `${rest}${url.search}`, headers, timeout: 30_000 }, (r) => {
      const out: http.OutgoingHttpHeaders = { ...r.headers };
      delete out["set-cookie"];
      res.writeHead(r.statusCode ?? 502, { ...out, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      r.pipe(res);
    });
    up.on("timeout", () => up.destroy());
    up.on("error", () => { if (!res.headersSent) fail(502, "The app is not answering."); else res.destroy(); });
    req.pipe(up);
  }
}
