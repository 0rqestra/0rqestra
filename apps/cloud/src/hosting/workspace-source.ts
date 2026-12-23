// Where a deploy of a SHARED project gets its files: the project's workspace on the workspace server (the same files the members edit and
// sync), not a copy in anyone's bucket and not GitHub. The worker reads them with a short ticket that the database makes for the person who
// asked (supabase/migrations/20261222100000_hosting_workspace.sql), so the server decides, on every request, whether that person may still
// read this project. Read-only: nothing is written to the workspace.
//
//   1. a ticket for this request (never stored, ten minutes)
//   2. the workspace's version, the file list with every file's SHA-256, then the version again: the files are one snapshot only if the
//      version did not move while they were read, otherwise the copy starts over (three tries)
//   3. every file is read, checked against its listed SHA-256 and the server's ETag, and written only inside the deploy's own folder
//
// The workspace server never stores credentials, dependencies, caches or the app's own folders (its sync rules), and this refuses them
// as well, so a deploy never carries a secret or a node_modules folder from someone's disk.

import { createHash } from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { safeRel, writeInside } from "../production";
import { HostingError } from "./controller";
import type { HostingRequest, HostingSource } from "./service";

export interface WorkspaceTicket {
  ticket: string;
  endpoint: string;
  project: string;
}

export interface WorkspaceSourceOptions {
  // Asks the database for a ticket for a request this worker holds (hosting_workspace_ticket).
  ticketFor(request: string): Promise<WorkspaceTicket>;
  // What is used for a project that is not shared (the person's own project in the cloud bucket).
  fallback: HostingSource;
  maxBytes?: number;
  maxFiles?: number;
  maxFileBytes?: number;
  // Only for tests: allow a workspace server on this machine, over plain HTTP.
  allowLocal?: boolean;
  timeoutMs?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
const NOT_COPIED = new Set(["node_modules", ".git", ".orqestra", ".orqestra-sync"]);
const SECRET = [/^\.env$/, /^\.env\.(?!(example|sample|template|dist)$).+$/, /\.(pem|key|p12|pfx|ppk|jks|keystore|tfstate)$/, /^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)/, /^(\.npmrc|\.netrc|\.git-credentials|credentials\.json)$/];

// An address the worker must never fetch from: this machine, private and link-local ranges (the provider's metadata address among them).
export function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a = 0, b = 0] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (net.isIPv6(address)) {
    const v = address.toLowerCase();
    if (v === "::" || v === "::1" || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("fc") || v.startsWith("fd")) return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    return mapped ? isPrivateAddress(mapped[1]!) : false;
  }
  return true;
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export class WorkspaceHostingSource implements HostingSource {
  constructor(private readonly o: WorkspaceSourceOptions) {}

  async pull(owner: string, project: string, into: string, request?: HostingRequest): Promise<string | void> {
    if (!request?.sharedProject) return this.o.fallback.pull(owner, project, into, request);
    if (!UUID.test(request.sharedProject)) throw new HostingError("This project cannot be hosted.");
    let t: WorkspaceTicket;
    try {
      t = await this.o.ticketFor(request.id);
    } catch {
      // The database says why (the person who asked is no longer an editor, the workspace is off); the worker does not repeat it.
      throw new HostingError("The project's files cannot be read for this deploy. Ask again, and check that you can still edit the project.");
    }
    if (t.project !== request.sharedProject || !/^[0-9a-f]{64}$/.test(t.ticket)) throw new HostingError("The workspace did not give access to this project.");
    const base = await this.checkedEndpoint(t.endpoint);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const snapshot = await this.snapshot(base, t, into);
      if (snapshot) return `Files from workspace version ${snapshot.head} (${snapshot.files} files, ${Math.max(1, Math.round(snapshot.bytes / 1024))} KB, checked).`;
    }
    throw new HostingError("The project kept changing while its files were copied. Try again in a moment.");
  }

  private async checkedEndpoint(endpoint: string): Promise<URL> {
    let u: URL;
    try {
      u = new URL(endpoint);
    } catch {
      throw new HostingError("The workspace address is not valid.");
    }
    if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) throw new HostingError("The workspace address is not valid.");
    if (this.o.allowLocal) return u;
    // Only HTTPS on the standard port, and never at an address that is this machine or a private network.
    if (u.protocol !== "https:" || (u.port && u.port !== "443")) throw new HostingError("The workspace must be reached over HTTPS.");
    if (net.isIP(u.hostname.replace(/^\[|\]$/g, "")) && isPrivateAddress(u.hostname.replace(/^\[|\]$/g, ""))) throw new HostingError("The workspace address is not allowed.");
    return u;
  }

  // One request, to the workspace server only. The address is looked up here and refused if it is private, so a name that points inside
  // cannot be used to read from the worker's own network.
  private get(base: URL, p: string, ticket: string, maxBytes: number): Promise<Reply> {
    const secure = base.protocol === "https:";
    const lookup: net.LookupFunction = (hostname, options, cb) => {
      dns.lookup(hostname, { ...(options as dns.LookupOptions), all: true }, (error, addresses) => {
        const list = (Array.isArray(addresses) ? addresses : []) as dns.LookupAddress[];
        if (error || list.length === 0) return (cb as (e: Error | null, a?: string, f?: number) => void)(error ?? new Error("no address"));
        if (!this.o.allowLocal && list.some((a) => isPrivateAddress(a.address))) return (cb as (e: Error | null, a?: string, f?: number) => void)(new Error("private address"));
        const first = list[0]!;
        return (cb as (e: Error | null, a?: string, f?: number) => void)(null, first.address, first.family);
      });
    };
    return new Promise<Reply>((resolve, reject) => {
      const req = (secure ? https : http).request(
        { protocol: base.protocol, hostname: base.hostname.replace(/^\[|\]$/g, ""), port: base.port || (secure ? 443 : 80), path: p, method: "GET", lookup, timeout: this.o.timeoutMs ?? 30_000,
          headers: { authorization: `Workspace ${ticket}`, "x-forwarded-proto": "https", accept: "*/*" } },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > maxBytes) {
              req.destroy();
              reject(new HostingError("A file in the workspace is larger than a deploy may carry."));
              return;
            }
            chunks.push(c);
          });
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
          res.on("error", reject);
        },
      );
      req.on("timeout", () => req.destroy(new Error("timed out")));
      req.on("error", (e: Error) => reject(new HostingError(e.message === "private address" ? "The workspace address is not allowed." : "The workspace could not be reached.")));
      req.end();
    });
  }

  private async head(base: URL, projectId: string, ticket: string): Promise<number> {
    const r = await this.get(base, `/v1/workspaces/${projectId}/events?since=0&limit=1`, ticket, 1_000_000);
    if (r.status === 401 || r.status === 403) throw new HostingError("The workspace did not give access to this project.");
    if (r.status !== 200) throw new HostingError("The workspace could not be read.");
    let head: unknown;
    try {
      head = (JSON.parse(r.body.toString("utf8")) as { head?: unknown }).head;
    } catch {
      throw new HostingError("The workspace gave an unreadable answer.");
    }
    if (typeof head !== "number" || !Number.isSafeInteger(head) || head < 0) throw new HostingError("The workspace gave an unreadable answer.");
    return head;
  }

  // The whole project as it was at one version, or null if it changed while it was read.
  private async snapshot(base: URL, t: WorkspaceTicket, into: string): Promise<{ head: number; files: number; bytes: number } | null> {
    const maxBytes = this.o.maxBytes ?? 500 * 1024 * 1024;
    const maxFiles = this.o.maxFiles ?? 10_000;
    const maxFileBytes = this.o.maxFileBytes ?? 100 * 1024 * 1024;
    const before = await this.head(base, t.project, t.ticket);
    const listed = await this.get(base, `/v1/workspaces/${t.project}/files`, t.ticket, 20_000_000);
    if (listed.status !== 200) throw new HostingError("The workspace could not be read.");
    let entries: unknown;
    try {
      entries = (JSON.parse(listed.body.toString("utf8")) as { files?: unknown }).files;
    } catch {
      throw new HostingError("The workspace gave an unreadable file list.");
    }
    if (!Array.isArray(entries)) throw new HostingError("The workspace gave an unreadable file list.");
    const wanted: { rel: string; sha256: string; size: number }[] = [];
    const seen = new Set<string>();
    for (const e of entries as Record<string, unknown>[]) {
      const rel = typeof e?.path === "string" ? e.path : "";
      const sha = typeof e?.sha256 === "string" ? e.sha256 : "";
      const size = typeof e?.size === "number" && Number.isSafeInteger(e.size) && e.size >= 0 ? e.size : -1;
      if (!safeRel(rel) || !SHA.test(sha) || size < 0 || seen.has(rel)) throw new HostingError("The workspace gave an unreadable file list.");
      seen.add(rel);
      const parts = rel.split("/");
      if (parts.some((part) => NOT_COPIED.has(part)) || SECRET.some((r) => r.test(parts[parts.length - 1] ?? ""))) continue;
      wanted.push({ rel, sha256: sha, size });
    }
    if (wanted.length === 0) throw new HostingError("The project has no files in the workspace yet.");
    if (wanted.length > maxFiles) throw new HostingError(`The project has more than ${maxFiles} files, which is too many to host.`);
    let total = 0;
    for (const f of wanted) {
      if (f.size > maxFileBytes) throw new HostingError(`${f.rel} is larger than ${Math.round(maxFileBytes / 1024 / 1024)} MB.`);
      total += f.size;
    }
    if (total > maxBytes) throw new HostingError(`The project is larger than ${Math.round(maxBytes / 1024 / 1024)} MB, which is too much to host.`);

    // A few files at a time. Each is checked against what the list said it was, and against the server's own tag for it.
    const queue = [...wanted];
    let bytes = 0;
    const worker = async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const r = await this.get(base, `/v1/workspaces/${t.project}/files/${f.rel.split("/").map(encodeURIComponent).join("/")}`, t.ticket, maxFileBytes);
        // A file that was changed or removed after the list was made means this is not one snapshot: start over.
        if (r.status === 404) throw new Changed();
        if (r.status !== 200) throw new HostingError("The workspace could not be read.");
        const sha = createHash("sha256").update(r.body).digest("hex");
        const tag = /^"?([0-9a-f]{64})"?$/.exec(String(r.headers.etag ?? ""))?.[1];
        if (sha !== f.sha256 || r.body.length !== f.size) {
          if (tag && tag !== f.sha256) throw new Changed();
          throw new HostingError(`${f.rel} did not match its checksum, so nothing was deployed.`);
        }
        writeInside(into, f.rel, r.body);
        bytes += r.body.length;
      }
    };
    try {
      await Promise.all([worker(), worker(), worker(), worker()]);
    } catch (e) {
      if (e instanceof Changed) return this.restart(into);
      throw e;
    }
    const after = await this.head(base, t.project, t.ticket);
    if (after !== before) return this.restart(into);
    return { head: after, files: wanted.length, bytes };
  }

  // Empties what was copied so far, so the next try starts clean.
  private restart(into: string): null {
    for (const name of fs.readdirSync(into)) fs.rmSync(`${into}/${name}`, { recursive: true, force: true });
    return null;
  }
}

class Changed extends Error {}
