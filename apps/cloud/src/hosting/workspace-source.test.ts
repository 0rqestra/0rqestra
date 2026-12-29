import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { LocalStorage } from "../../../live-server/src/workspace/provision";
import { createWorkspaceServer } from "../../../live-server/src/workspace/server";
import { WorkspaceStore } from "../../../live-server/src/workspace/store";
import { TicketError, type TicketAccess, type TicketChecker } from "../../../live-server/src/workspace/tickets";
import { HostingError } from "./controller";
import type { HostingRequest, HostingSource } from "./service";
import { isPrivateAddress, WorkspaceHostingSource } from "./workspace-source";

// The hosting worker's way to a shared project's files, against the REAL workspace server (apps/live-server) and its own ticket rules, and
// against a stand-in server that sends what a real one never would: a list with paths that leave the folder, a file that is not what its
// list said, a project that moves while it is copied.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-wsrc-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const P = crypto.randomUUID();
const OTHER = crypto.randomUUID();
const ANN = crypto.randomUUID();
const sha = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");
const request = (over: Partial<HostingRequest> = {}): HostingRequest => ({ id: crypto.randomUUID(), ownerId: ANN, projectId: `${P}-0123456789abcdef`, action: "deploy", manual: undefined, limits: {}, sharedProject: P, requestedBy: ANN, ...over });
const folder = () => fs.mkdtempSync(path.join(tmp, "into-"));
const tree = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (d: string) => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f); else out[path.relative(dir, f).split(path.sep).join("/")] = sha(fs.readFileSync(f)); } };
  walk(dir);
  return out;
};
const fallback = (): HostingSource & { calls: number } => ({ calls: 0, pull() { this.calls += 1; return Promise.resolve(); } });
const message = async (p: Promise<unknown>): Promise<string> => { try { await p; return "no error"; } catch (e) { return e instanceof HostingError ? e.message : `OTHER: ${String(e)}`; } };

let servers: http.Server[] = [];
afterEach(() => { for (const s of servers) s.close(); servers = []; });
const listen = async (server: http.Server): Promise<URL> => { await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); servers.push(server); return new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`); };

// Tickets as Supabase answers them: one per person and project, until it ends.
class Tickets implements TicketChecker {
  readonly valid = new Map<string, TicketAccess & { projectId: string }>();
  issue(projectId: string, userId: string, role: TicketAccess["role"] = "member"): string { const t = crypto.randomBytes(32).toString("hex"); this.valid.set(t, { projectId, userId, role, expiresAt: Date.now() + 600_000 }); return t; }
  async check(t: string, projectId: string): Promise<TicketAccess> { const v = this.valid.get(t); if (!v || v.projectId !== projectId) throw new TicketError("unauthorized", "no"); return v; }
}

async function realServer(files: Record<string, Buffer | string>) {
  const root = path.join(tmp, `ws-${crypto.randomUUID()}`);
  const store = new WorkspaceStore(root);
  await store.ensureProject(P, 4 * 1024 * 1024);
  for (const [rel, body] of Object.entries(files)) await store.write(P, rel, Buffer.from(body), null, ANN, null);
  const tickets = new Tickets();
  const base = await listen(createWorkspaceServer({ store, tickets, storage: new LocalStorage(root), defaultQuotaBytes: 4 * 1024 * 1024, maxQuotaBytes: 8 * 1024 * 1024, allowInsecure: true }));
  return { store, tickets, base };
}
const sourceFor = (base: URL, tickets: Tickets, over: Partial<ConstructorParameters<typeof WorkspaceHostingSource>[0]> = {}) =>
  new WorkspaceHostingSource({ ticketFor: async () => ({ ticket: tickets.issue(P, ANN), endpoint: base.origin, project: P }), fallback: fallback(), allowLocal: true, ...over });

describe("files of a shared project, from its workspace", () => {
  it("copies the project's files exactly as the workspace holds them, checked one by one", async () => {
    const bin = crypto.randomBytes(5000);
    const { base, tickets } = await realServer({ "index.html": "<h1>Padel</h1>", "src/app.js": "console.log(1)", "assets/logo.bin": bin, "package.json": '{"name":"x","scripts":{"start":"node src/app.js"}}', "package-lock.json": "{}" });
    const into = folder();
    const note = await sourceFor(base, tickets).pull(ANN, "p", into, request());
    expect(tree(into)).toEqual({ "index.html": sha("<h1>Padel</h1>"), "src/app.js": sha("console.log(1)"), "assets/logo.bin": sha(bin), "package.json": sha('{"name":"x","scripts":{"start":"node src/app.js"}}'), "package-lock.json": sha("{}") });
    expect(note).toMatch(/Files from workspace version \d+ \(5 files/);
  });

  it("never carries credentials, dependencies or the app's own folders, even if a server listed them", async () => {
    const files: Record<string, Buffer | string> = { "index.html": "ok", ".env": "KEY=1", "node_modules/x/index.js": "x", ".git/config": "x", "sub/.GIT/config": "x", "git~1/config": "x", ".orqestra/state.json": "{}", "keys/server.pem": "x", ".env.production": "K=2", ".env.example": "K=" };
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname.endsWith("/events")) return void res.end(JSON.stringify({ head: 7 }));
      if (url.pathname.endsWith("/files")) return void res.end(JSON.stringify({ files: Object.entries(files).map(([p, b]) => ({ path: p, size: Buffer.byteLength(b), sha256: sha(b as string) })) }));
      const rel = decodeURIComponent(url.pathname.split("/files/")[1] ?? "");
      const b = files[rel];
      if (!b) { res.statusCode = 404; return void res.end(); }
      res.setHeader("etag", `"${sha(b as string)}"`);
      res.end(b);
    });
    const base = await listen(server);
    const into = folder();
    await new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: "a".repeat(64), endpoint: base.origin, project: P }), fallback: fallback(), allowLocal: true }).pull(ANN, "p", into, request());
    expect(Object.keys(tree(into)).sort()).toEqual([".env.example", "index.html"]);
  });

  it("refuses a file list with a path that leaves the folder, a repeated path or a listing that is not a list, and writes nothing outside", async () => {
    const bad: unknown[] = [
      [{ path: "../evil.txt", size: 1, sha256: sha("x") }],
      [{ path: "/etc/passwd", size: 1, sha256: sha("x") }],
      [{ path: "a/../../b", size: 1, sha256: sha("x") }],
      [{ path: "a\\b", size: 1, sha256: sha("x") }],
      [{ path: "a", size: 1, sha256: sha("x") }, { path: "a", size: 1, sha256: sha("x") }],
      [{ path: "a", size: 1, sha256: "nothex" }],
      "not a list",
    ];
    for (const files of bad) {
      const base = await listen(http.createServer((req, res) => res.end(String(req.url).endsWith("/events?since=0&limit=1") ? JSON.stringify({ head: 1 }) : JSON.stringify({ files }))));
      const into = folder();
      expect(await message(new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: "b".repeat(64), endpoint: base.origin, project: P }), fallback: fallback(), allowLocal: true }).pull(ANN, "p", into, request()))).toMatch(/unreadable file list/);
      expect(fs.existsSync(path.join(tmp, "evil.txt"))).toBe(false);
      expect(fs.readdirSync(into)).toEqual([]);
    }
  });

  it("stops, and deploys nothing, when a file is not what the list said it was", async () => {
    const real = Buffer.from("real file");
    const base = await listen(http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname.endsWith("/events")) return void res.end(JSON.stringify({ head: 1 }));
      if (url.pathname.endsWith("/files")) return void res.end(JSON.stringify({ files: [{ path: "a.txt", size: real.length, sha256: sha(real) }] }));
      res.setHeader("etag", `"${sha(real)}"`);
      res.end(Buffer.from("tampered!"));
    }));
    expect(await message(new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: "c".repeat(64), endpoint: base.origin, project: P }), fallback: fallback(), allowLocal: true }).pull(ANN, "p", folder(), request()))).toMatch(/a\.txt did not match its checksum/);
  });

  it("starts again when the project changes while it is copied, and gives up after three tries", async () => {
    let head = 1;
    let calls = 0;
    const body = Buffer.from("v");
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname.endsWith("/events")) { calls += 1; return void res.end(JSON.stringify({ head })); }
      if (url.pathname.endsWith("/files")) return void res.end(JSON.stringify({ files: [{ path: "a.txt", size: body.length, sha256: sha(body) }] }));
      head += 1;
      res.setHeader("etag", `"${sha(body)}"`);
      res.end(body);
    });
    const base = await listen(server);
    expect(await message(new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: "d".repeat(64), endpoint: base.origin, project: P }), fallback: fallback(), allowLocal: true }).pull(ANN, "p", folder(), request()))).toMatch(/kept changing/);
    expect(calls).toBe(6);
    // A project that settles after one change is copied on the second try.
    head = 1; calls = 0;
    let moved = false;
    const calm = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname.endsWith("/events")) return void res.end(JSON.stringify({ head }));
      if (url.pathname.endsWith("/files")) return void res.end(JSON.stringify({ files: [{ path: "a.txt", size: body.length, sha256: sha(body) }] }));
      if (!moved) { moved = true; head += 1; }
      res.setHeader("etag", `"${sha(body)}"`);
      res.end(body);
    });
    const base2 = await listen(calm);
    const into = folder();
    expect(await new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: "d".repeat(64), endpoint: base2.origin, project: P }), fallback: fallback(), allowLocal: true }).pull(ANN, "p", into, request())).toMatch(/workspace version 2/);
    expect(tree(into)).toEqual({ "a.txt": sha(body) });
  });

  it("is refused by the workspace server when the person's access has ended, and says so without repeating why", async () => {
    const { base, tickets } = await realServer({ "index.html": "x" });
    const t = tickets.issue(P, ANN);
    tickets.valid.clear();
    const m = await message(new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: t, endpoint: base.origin, project: P }), fallback: fallback(), allowLocal: true }).pull(ANN, "p", folder(), request()));
    expect(m).toBe("The workspace did not give access to this project.");
    // A ticket for another project is no way in either.
    const wrong = tickets.issue(OTHER, ANN);
    expect(await message(new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: wrong, endpoint: base.origin, project: P }), fallback: fallback(), allowLocal: true }).pull(ANN, "p", folder(), request()))).toBe("The workspace did not give access to this project.");
  });

  it("does not tell what the database said when it refused a ticket, and does not read files for a ticket that names another project", async () => {
    const f = fallback();
    const m = await message(new WorkspaceHostingSource({ ticketFor: () => Promise.reject(new Error("hosting_requester_not_editor: secret detail")), fallback: f, allowLocal: true }).pull(ANN, "p", folder(), request()));
    expect(m).toMatch(/cannot be read for this deploy/);
    expect(m).not.toMatch(/secret detail|hosting_requester/);
    expect(await message(new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: "e".repeat(64), endpoint: "http://127.0.0.1:1", project: OTHER }), fallback: f, allowLocal: true }).pull(ANN, "p", folder(), request()))).toBe("The workspace did not give access to this project.");
  });

  it("uses the person's own cloud copy for a project that is not shared", async () => {
    const f = fallback();
    await new WorkspaceHostingSource({ ticketFor: () => Promise.reject(new Error("not used")), fallback: f }).pull(ANN, "p", folder(), request({ sharedProject: undefined }));
    expect(f.calls).toBe(1);
  });

  it("only talks to a workspace on a public HTTPS address", async () => {
    const s = new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: "f".repeat(64), endpoint: "x", project: P }), fallback: fallback() });
    for (const endpoint of ["http://workspace.example.com", "https://127.0.0.1", "https://10.1.2.3", "https://169.254.169.254", "https://[::1]", "https://192.168.0.5", "https://workspace.example.com:8443", "https://u:p@workspace.example.com", "https://workspace.example.com/x?y=1", "not a url"]) {
      const src = new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: "f".repeat(64), endpoint, project: P }), fallback: fallback() });
      expect(await message(src.pull(ANN, "p", folder(), request())), endpoint).toMatch(/must be reached over HTTPS|address is not (valid|allowed)/);
    }
    expect(s).toBeTruthy();
    for (const a of ["127.0.0.1", "10.0.0.1", "172.16.5.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "224.0.0.1"]) expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["8.8.8.8", "161.35.194.152", "172.32.0.1", "100.63.0.1", "2606:4700::1111"]) expect(isPrivateAddress(a), a).toBe(false);
  });

  it("refuses a name that points inside the worker's own network, when it connects and not only when it is read", async () => {
    // "localhost" is an ordinary name: it passes the address check of the text and is stopped only when it is looked up.
    const src = new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: "9".repeat(64), endpoint: "https://localhost", project: P }), fallback: fallback() });
    expect(await message(src.pull(ANN, "p", folder(), request()))).toBe("The workspace address is not allowed.");
  });

  it("refuses a project that is too big to host, before it reads any file", async () => {
    let reads = 0;
    const base = await listen(http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (url.pathname.endsWith("/events")) return void res.end(JSON.stringify({ head: 1 }));
      if (url.pathname.endsWith("/files")) return void res.end(JSON.stringify({ files: [{ path: "big.bin", size: 5000, sha256: sha("x") }, { path: "b.bin", size: 5000, sha256: sha("y") }] }));
      reads += 1; res.end("x");
    }));
    const mk = (limits: { maxBytes?: number; maxFiles?: number; maxFileBytes?: number }) => new WorkspaceHostingSource({ ticketFor: () => Promise.resolve({ ticket: "1".repeat(64), endpoint: base.origin, project: P }), fallback: fallback(), allowLocal: true, ...limits });
    expect(await message(mk({ maxBytes: 8000 }).pull(ANN, "p", folder(), request()))).toMatch(/too much to host/);
    expect(await message(mk({ maxFiles: 1 }).pull(ANN, "p", folder(), request()))).toMatch(/too many to host/);
    expect(await message(mk({ maxFileBytes: 4000 }).pull(ANN, "p", folder(), request()))).toMatch(/larger than/);
    expect(reads).toBe(0);
  });

  it("says how the files get there when a project has none yet", async () => {
    const { base, tickets } = await realServer({});
    const said = await message(sourceFor(base, tickets).pull(ANN, "p", folder(), request()));
    expect(said).toMatch(/no saved files yet.*Review changes.*Apply selected changes/);
    // The window shows at most this much of it (hosting-ui.mjs).
    expect(said.length).toBeLessThanOrEqual(240);
  });
});
