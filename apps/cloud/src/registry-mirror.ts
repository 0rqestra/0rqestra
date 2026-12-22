import http from "node:http";
import net from "node:net";

// Packages for a run's container without a way to send anything out. A command the person approved for installs
// reaches npm and PyPI only through this mirror on the worker, never through a tunnel: the mirror forwards reads
// (GET and HEAD, no body, no query string) of package metadata and files to the registries over HTTPS, and points the
// links in their answers back at itself. Publishing (PUT), logging in, audits and searches (POST, or /-/ paths) are
// refused, so `npm publish`, `twine upload` and the like cannot work, whatever a command does.
//
// Who may use it: the container of a run while one of its approved commands runs (allow/disallow, by the container's
// own address on its own network), so a command nobody approved gets nothing. Every byte counts against the run's
// network limit (the same budget as the egress proxy), and the number of requests is capped.
//
// What remains: a read names a package, so a command could still spell data into package names that the registry
// sees in its own logs. Those logs are not readable by anyone outside the registry; docs/molnkorning.md lists it.

export interface MirrorUpstream {
  // The first path segment the container uses, the registry's own origin, and links in answers to point back here.
  prefix: string;
  origin: string;
  rewrite: { from: string; to: string }[];
}

export const MIRRORED: MirrorUpstream[] = [
  { prefix: "npm", origin: "https://registry.npmjs.org", rewrite: [{ from: "https://registry.npmjs.org/", to: "npm/" }] },
  { prefix: "pypi-simple", origin: "https://pypi.org/simple", rewrite: [{ from: "https://files.pythonhosted.org/", to: "pypi-files/" }] },
  { prefix: "pypi-files", origin: "https://files.pythonhosted.org", rewrite: [] },
];

export type MirrorFetch = (url: string, init: { method: string; headers: Record<string, string>; redirect: "manual"; signal: AbortSignal }) => Promise<Response>;

export interface MirrorEntry {
  at: number;
  method: string;
  path: string;
  status: number;
  bytes: number;
}

interface Window {
  runId: string;
  ip: string;
}

interface RunState {
  // Bytes the run may still move (shared with the egress proxy through spend()).
  spend: (bytes: number) => boolean;
  requests: number;
  log: MirrorEntry[];
}

const SAFE_PATH = /^\/(npm|pypi-simple|pypi-files)\/([A-Za-z0-9@._~%+/-]{1,400})$/;
const REWRITABLE = /json|html|text/;

export class RegistryMirror {
  private server: http.Server | null = null;
  private readonly windows = new Map<string, Window>();
  private readonly runs = new Map<string, RunState>();

  constructor(private readonly o: { fetch?: MirrorFetch; maxRequests?: number; timeoutMs?: number } = {}) {}

  async listen(host: string, port = 0): Promise<{ host: string; port: number }> {
    const server = http.createServer((req, res) => void this.serve(req, res));
    // A tunnel is never offered.
    server.on("connect", (_req, socket: net.Socket) => socket.end("HTTP/1.1 405 Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => resolve());
    });
    this.server = server;
    const a = server.address() as net.AddressInfo;
    return { host: a.address, port: a.port };
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
  }

  open(runId: string, spend: (bytes: number) => boolean): void {
    this.runs.set(runId, { spend, requests: 0, log: [] });
  }

  end(runId: string): void {
    this.runs.delete(runId);
    for (const [id, w] of this.windows) if (w.runId === runId) this.windows.delete(id);
  }

  log(runId: string): MirrorEntry[] {
    return this.runs.get(runId)?.log ?? [];
  }

  // The run's container may read packages from now until disallow(id): while one approved command runs.
  allow(runId: string, ip: string): string {
    if (!this.runs.has(runId)) throw new Error("Unknown run.");
    if (!net.isIP(ip)) throw new Error("Invalid address.");
    const id = `${runId}:${Math.random().toString(36).slice(2)}`;
    this.windows.set(id, { runId, ip });
    return id;
  }

  disallow(id: string): void {
    this.windows.delete(id);
  }

  // The settings a container's command gets to install through the mirror at `base` (http://<gateway>:<port>).
  static env(base: string): string[] {
    const host = new URL(base).hostname;
    return [
      `npm_config_registry=${base}/npm/`,
      "npm_config_audit=false", "npm_config_fund=false", "npm_config_update_notifier=false",
      `COREPACK_NPM_REGISTRY=${base}/npm`,
      `YARN_REGISTRY=${base}/npm/`, `YARN_NPM_REGISTRY_SERVER=${base}/npm`,
      `PIP_INDEX_URL=${base}/pypi-simple/`, `PIP_TRUSTED_HOST=${host}`, `UV_INDEX_URL=${base}/pypi-simple/`, `UV_INSECURE_HOST=${host}`,
      "PIP_DISABLE_PIP_VERSION_CHECK=1",
    ];
  }

  private runFor(ip: string | undefined): { runId: string; state: RunState } | null {
    const addr = (ip ?? "").replace(/^::ffff:/, "");
    for (const w of this.windows.values()) {
      if (w.ip !== addr) continue;
      const state = this.runs.get(w.runId);
      if (state) return { runId: w.runId, state };
    }
    return null;
  }

  private async serve(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method ?? "";
    const raw = req.url ?? "";
    const run = this.runFor(req.socket.remoteAddress);
    const entry: MirrorEntry = { at: Date.now(), method, path: raw.slice(0, 200), status: 0, bytes: 0 };
    const refuse = (status: number, text: string) => {
      entry.status = status;
      run?.state.log.push(entry);
      res.writeHead(status, { "content-type": "text/plain", connection: "close" }).end(`${text}\n`);
      req.resume();
    };
    if (!run) return refuse(403, "Installing needs a command the person approved.");
    if (method !== "GET" && method !== "HEAD") return refuse(405, "The package mirror only reads packages: nothing can be published or sent.");
    if (req.headers["content-length"] && req.headers["content-length"] !== "0") return refuse(400, "No request body.");
    const pathOnly = raw.split("?")[0]!;
    const m = SAFE_PATH.exec(pathOnly);
    // npm's own API lives under /-/ (login, search, audits); the only /-/ read allowed is a package's tarball.
    const tarball = /^(@[^/]+\/)?[^/@-][^/]*\/-\/[^/]+\.tgz$/;
    if (!m || pathOnly.includes("..") || m[2]!.startsWith("-") || (m[2]!.includes("/-/") && !(m[1] === "npm" && tarball.test(m[2]!)))) return refuse(404, "Not a package.");
    if (run.state.requests >= (this.o.maxRequests ?? 20_000)) return refuse(429, "Too many package requests for this run.");
    run.state.requests += 1;
    const up = MIRRORED.find((u) => u.prefix === m[1])!;
    const host = String(req.headers.host ?? "");
    const base = /^[0-9a-fA-F.:[\]]{3,60}:\d{1,5}$/.test(host) ? `http://${host}` : null;
    const fetcher: MirrorFetch = this.o.fetch ?? ((url, init) => fetch(url, init));
    let url = `${up.origin}/${m[2]}`;
    let reply: Response | null = null;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.o.timeoutMs ?? 60_000);
    req.on("close", () => { if (!res.writableEnded) abort.abort(); });
    try {
      // Redirects are followed here, only within the same registry.
      for (let hop = 0; hop < 4; hop++) {
        reply = await fetcher(url, {
          method,
          headers: { accept: String(req.headers.accept ?? "*/*").slice(0, 300), "accept-encoding": "identity", "user-agent": "orqestra-cloud-mirror" },
          redirect: "manual",
          signal: abort.signal,
        });
        const to = reply.headers.get("location");
        if (reply.status < 300 || reply.status >= 400 || !to) break;
        const next = new URL(to, url);
        if (next.origin !== new URL(up.origin).origin) { reply = null; break; }
        url = next.toString();
      }
      if (!reply) return refuse(502, "The registry sent us elsewhere.");
      const type = reply.headers.get("content-type") ?? "application/octet-stream";
      const headers: Record<string, string> = { "content-type": type, connection: "close" };
      for (const k of ["etag", "last-modified", "cache-control"]) { const v = reply.headers.get(k); if (v) headers[k] = v; }
      entry.status = reply.status;
      if (method === "HEAD" || !reply.body) {
        res.writeHead(reply.status, headers).end();
        run.state.log.push(entry);
        return;
      }
      if (REWRITABLE.test(type) && base) {
        const text = await reply.text();
        let body = text;
        for (const r of up.rewrite) body = body.split(r.from).join(`${base}/${r.to}`);
        const out = Buffer.from(body);
        entry.bytes = out.length;
        if (!run.state.spend(out.length)) return refuse(429, "The run's network limit is used up.");
        res.writeHead(reply.status, { ...headers, "content-length": String(out.length) }).end(out);
        run.state.log.push(entry);
        return;
      }
      const length = reply.headers.get("content-length");
      if (length) headers["content-length"] = length;
      res.writeHead(reply.status, headers);
      const reader = reply.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        entry.bytes += value.length;
        if (!run.state.spend(value.length)) {
          abort.abort();
          res.destroy();
          entry.status = 429;
          break;
        }
        if (!res.write(value)) await new Promise((r) => res.once("drain", r));
      }
      if (!res.destroyed) res.end();
      run.state.log.push(entry);
    } catch {
      if (!res.headersSent) return refuse(502, "The registry could not be reached.");
      res.destroy();
      run.state.log.push(entry);
    } finally {
      clearTimeout(timer);
    }
  }
}
