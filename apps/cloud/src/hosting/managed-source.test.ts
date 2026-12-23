import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { HostingError } from "./controller";
import type { HostingRequest, HostingSource } from "./service";
import { WorkspaceHostingSource, type WorkspaceOpen } from "./workspace-source";

// A deploy of a project in 0rqestra Cloud (a "managed" workspace): the database says which files there are and at which workspace version, and the contents are read
// by their SHA-256. Against a stand-in for the database and for Storage, that sends what the real ones never would: a content that is not what its hash says, a list with
// paths that leave the folder, a content that is gone, a workspace that moves while the copy is made.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-msrc-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const P = crypto.randomUUID();
const ANN = crypto.randomUUID();
const sha = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");
const request = (over: Partial<HostingRequest> = {}): HostingRequest => ({ id: crypto.randomUUID(), ownerId: ANN, projectId: `${P}-0123456789abcdef`, action: "deploy", ...over }) as HostingRequest;
const folder = () => fs.mkdtempSync(path.join(tmp, "into-"));
const tree = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (d: string) => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f); else out[path.relative(dir, f).split(path.sep).join("/")] = fs.readFileSync(f, "utf8"); } };
  walk(dir);
  return out;
};
const message = async (p: Promise<unknown>): Promise<string> => { try { await p; return "no error"; } catch (e) { return e instanceof HostingError ? e.message : `OTHER: ${String(e)}`; } };
const fallback = (): HostingSource & { calls: number } => ({ calls: 0, pull() { this.calls += 1; return Promise.resolve(); } });

// What the database and Storage hold, as strings by path; each call to open() reads the current state.
function workspace(initial: Record<string, string>) {
  const w = { files: { ...initial }, head: 7, blobs: new Map<string, Buffer>(), opens: 0, reads: [] as string[], onRead: null as null | (() => void), corrupt: new Set<string>(), asked: [] as string[] };
  const store = () => { for (const body of Object.values(w.files)) w.blobs.set(sha(body), Buffer.from(body)); };
  store();
  const open = (id: string): Promise<WorkspaceOpen> => {
    w.opens += 1; w.asked.push(id); store();
    return Promise.resolve({ kind: "managed", project: P, head: w.head, files: Object.entries(w.files).sort().map(([p, b]) => ({ path: p, sha256: sha(b), size: Buffer.byteLength(b) })) });
  };
  const readBlob = (_p: string, h: string): Promise<Buffer | null> => {
    w.reads.push(h); w.onRead?.();
    if (w.corrupt.has(h)) return Promise.resolve(Buffer.alloc(w.blobs.get(h)?.length ?? 0, "x"));
    return Promise.resolve(w.blobs.get(h) ?? null);
  };
  const source = (over: Partial<ConstructorParameters<typeof WorkspaceHostingSource>[0]> = {}) => new WorkspaceHostingSource({ ticketFor: () => Promise.reject(new Error("a Cloud workspace has no ticket")), open, readBlob, fallback: fallback(), ...over });
  return { w, open, readBlob, source };
}

describe("files of a shared project in 0rqestra Cloud, for a deploy", () => {
  it("copies exactly the files the workspace lists, checks every one, and says which workspace version it used", async () => {
    const { w, source } = workspace({ "index.html": "<h1>hi</h1>", "src/server.js": "console.log(1)", "assets/logo.svg": "<svg/>" });
    const into = folder();
    const said = await source().pull(ANN, request().projectId, into, request({ sharedProject: P }));
    expect(tree(into)).toEqual(w.files);
    expect(said).toMatch(/workspace version 7 \(3 files/);
    expect(w.asked).toHaveLength(1);
  });

  it("never carries a secret, a dependency folder or git data, even when the workspace lists them", async () => {
    const { source } = workspace({ "index.html": "x", ".env": "KEY=1", ".env.local": "KEY=2", "node_modules/a/index.js": "x", ".git/config": "x", "key.pem": "x", "config/.env.example": "A=" });
    const into = folder();
    await source().pull(ANN, "p", into, request({ sharedProject: P }));
    expect(Object.keys(tree(into)).sort()).toEqual(["config/.env.example", "index.html"]);
  });

  it("refuses a content that is not what its hash says, and a list that leaves the folder, and leaves nothing it was not told about", async () => {
    const a = workspace({ "index.html": "real" });
    a.w.corrupt.add(sha("real"));
    expect(await message(a.source().pull(ANN, "p", folder(), request({ sharedProject: P })))).toMatch(/did not match its checksum/);
    // The list says a size that the content does not have, though its hash is right.
    const c = workspace({ "index.html": "real" });
    const lying = (): Promise<WorkspaceOpen> => Promise.resolve({ kind: "managed", project: P, head: 1, files: [{ path: "index.html", sha256: sha("real"), size: 999 }] });
    expect(await message(c.source({ open: lying }).pull(ANN, "p", folder(), request({ sharedProject: P })))).toMatch(/did not match its checksum/);
    for (const bad of ["../escape.txt", "/etc/passwd", "a/../../b", "a\\b", ""]) {
      const b = workspace({ "ok.txt": "x" });
      const into = folder();
      const evil = (): Promise<WorkspaceOpen> => Promise.resolve({ kind: "managed", project: P, head: 1, files: [{ path: bad, sha256: sha("x"), size: 1 }] });
      expect(await message(b.source({ open: evil }).pull(ANN, "p", into, request({ sharedProject: P }))), bad).toMatch(/unreadable file list/);
      expect(fs.existsSync(path.join(into, "..", "escape.txt"))).toBe(false);
    }
  });

  it("is for the project the request names: another project's answer is refused", async () => {
    const { source } = workspace({ "index.html": "x" });
    expect(await message(source().pull(ANN, "p", folder(), request({ sharedProject: crypto.randomUUID() })))).toMatch(/did not give access|cannot be read/);
  });

  it("starts over with a fresh list when a content is gone, and gives up after three tries", async () => {
    const { w, source } = workspace({ "a.txt": "one", "b.txt": "two" });
    let first = true;
    w.onRead = () => { if (first) { first = false; w.blobs.delete(sha("one")); w.files["a.txt"] = "one, changed"; w.head = 8; } };
    const into = folder();
    const said = await source().pull(ANN, "p", into, request({ sharedProject: P }));
    expect(tree(into)).toEqual({ "a.txt": "one, changed", "b.txt": "two" });
    expect(said).toMatch(/workspace version 8/);
    expect(w.opens).toBe(2);
    const gone = workspace({ "a.txt": "x" });
    const never = (): Promise<Buffer | null> => Promise.resolve(null);
    const m = await message(gone.source({ readBlob: never }).pull(ANN, "p", folder(), request({ sharedProject: P })));
    expect(m).toMatch(/kept changing/);
    expect(gone.w.opens).toBe(3);
  });

  it("says nothing usable when the database refuses (the person lost their edit right, the workspace is off): no files, and the reason is not repeated", async () => {
    const { source } = workspace({ "a.txt": "x" });
    const into = folder();
    const m = await message(source({ open: () => Promise.reject(new Error("hosting_requester_not_editor")) }).pull(ANN, "p", into, request({ sharedProject: P })));
    expect(m).toMatch(/cannot be read for this deploy/);
    expect(m).not.toMatch(/hosting_requester/);
    expect(fs.readdirSync(into)).toEqual([]);
  });

  it("applies the same limits as a workspace server: too many files, too large, none at all", async () => {
    expect(await message(workspace({ "a": "x", "b": "y" }).source({ maxFiles: 1 }).pull(ANN, "p", folder(), request({ sharedProject: P })))).toMatch(/too many/);
    expect(await message(workspace({ "a": "x".repeat(100) }).source({ maxFileBytes: 10 }).pull(ANN, "p", folder(), request({ sharedProject: P })))).toMatch(/larger than/);
    expect(await message(workspace({ ".env": "x" }).source().pull(ANN, "p", folder(), request({ sharedProject: P })))).toMatch(/no saved files/);
  });

  it("uses the person's own cloud copy for a project that is not shared, and asks the workspace for nothing", async () => {
    const { w, source } = workspace({ "a.txt": "x" });
    const fb = fallback();
    await source({ fallback: fb }).pull(ANN, "p", folder(), request());
    expect(fb.calls).toBe(1);
    expect(w.opens).toBe(0);
  });
});
