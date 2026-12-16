import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ChangesPage, SyncBackend, SyncChange } from "../workspace/remote-workspace";
import { WorkspaceSync } from "../workspace/workspace-sync";

// Part 1 of the live shared folder (docs/live-shared-folder-design.md): what two linked computers get
// TODAY, measured, before anything is built. Two real sync engines share one workspace that behaves like
// workspace_events + workspace_heads: every file change takes the next version and is announced once
// ("workspace_changed"), exactly as private.append_workspace_event does.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-live-baseline-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const sha = (d: Buffer) => crypto.createHash("sha256").update(d).digest("hex");

class Project {
  files = new Map<string, { sha256: string; data: Buffer }>();
  log: SyncChange[] = [];
  seq = 0;
  announced = 0; // "workspace_changed" sends (the Realtime messages the server makes)
  contentDownloads = 0;
  listCalls = 0;
  changeCalls = 0;

  backend(user: string): SyncBackend {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const ws = this;
    const never = async () => {
      throw new Error("not used");
    };
    return {
      kind: "managed",
      list: async () => {
        ws.listCalls++;
        return [...ws.files].map(([p, f]) => ({ path: p, size: f.data.length, sha256: f.sha256, updatedAt: "", updatedBy: null }));
      },
      get: never,
      put: never,
      remove: never,
      changes: async (since: number): Promise<ChangesPage> => {
        ws.changeCalls++;
        const events = ws.log.filter((e) => e.seq > since);
        return { head: ws.seq, oldest: 1, resync: false, events, last: events.reduce((n, e) => Math.max(n, e.seq), 0) };
      },
      getVersion: async (rel: string) => {
        ws.contentDownloads++;
        const f = ws.files.get(rel)!;
        return { data: f.data, sha256: f.sha256 };
      },
      storedVersion: never,
      putOp: async (rel: string, data: Buffer, base: string | null, opId: string) => {
        const cur = ws.files.get(rel);
        if ((base === null && cur) || (base !== null && cur?.sha256 !== base)) throw new Error("conflict");
        ws.files.set(rel, { sha256: sha(data), data: Buffer.from(data) });
        const seq = ++ws.seq;
        ws.announced++;
        ws.log.push({ opId, kind: "put", path: rel, from: null, sha256: sha(data), base: cur?.sha256 ?? null, size: data.length, actor: user, seq });
        return { sha256: sha(data), seq };
      },
      removeOp: never,
      renameOp: never,
    } as unknown as SyncBackend;
  }
}

function computer(project: Project, name: string) {
  const dir = path.join(tmp, `${name}-${crypto.randomUUID()}`);
  const sync = new WorkspaceSync({ dir, backend: project.backend(name), settleMs: 0 });
  return {
    sync,
    write: (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(sync.filesDir, rel)), { recursive: true });
      fs.writeFileSync(path.join(sync.filesDir, rel), text);
    },
    has: (rel: string) => fs.existsSync(path.join(sync.filesDir, rel)),
    read: (rel: string) => fs.readFileSync(path.join(sync.filesDir, rel), "utf8"),
  };
}

describe("today: what a partner gets of a linked project (Cloud)", () => {
  it("A's saved file reaches B's folder in one cycle; the content is fetched eagerly, for every file", async () => {
    const project = new Project();
    const a = computer(project, "a");
    const b = computer(project, "b");
    await a.sync.sync({ settleMs: 0 });
    await b.sync.sync({ settleMs: 0 });

    a.write("server/index.js", "console.log(1)");
    a.write("server/util.js", "exports.x = 1");
    const sent = await a.sync.sync({ settleMs: 0 });
    expect(sent.uploaded.sort()).toEqual(["server/index.js", "server/util.js"]);
    expect(project.announced).toBe(2); // one Realtime send per file change

    const got = await b.sync.sync({ settleMs: 0 });
    expect(got.downloaded.sort()).toEqual(["server/index.js", "server/util.js"]);
    expect(b.read("server/index.js")).toBe("console.log(1)");
    // Today B downloads the content of every changed file at once, whether or not B ever opens it.
    expect(project.contentDownloads).toBe(2);
    // What B's app is left with: file names in a report, no who/when feed, no diff, no "read-only view".
    expect(Object.keys(got).sort()).not.toContain("actors");
  });

  it("what the built-in rules keep out today, and what they do not", async () => {
    const project = new Project();
    const a = computer(project, "a");
    const b = computer(project, "b");
    a.write(".env", "KEY=secret");
    a.write("config/id_rsa", "private");
    a.write("certs/site.pem", "private");
    a.write("secrets.json", "{}");
    a.write("notes/plan.md", "agents' notes");
    a.write("dist/app.js", "built");
    a.write("build/out.js", "built");
    a.write("logs/run.log", "log");
    a.write("src/app.js", "ok");
    a.write(".git/config", "[remote]");
    a.write("sub/.git/HEAD", "ref");
    a.write(".github/workflows/ci.yml", "on: push");
    await a.sync.sync({ settleMs: 0 });
    await b.sync.sync({ settleMs: 0 });
    // Git's own folder never travels, at any depth. .github/ holds ordinary tracked files and does travel.
    expect(b.has(".git/config")).toBe(false);
    expect(b.has("sub/.git/HEAD")).toBe(false);
    expect(b.has(".github/workflows/ci.yml")).toBe(true);
    // Never leave the computer (built-in rules, both ends):
    for (const p of [".env", "config/id_rsa", "certs/site.pem", "secrets.json"]) expect(b.has(p), p).toBe(false);
    // Do leave it today (a gap for a live view that must never show them): notes, build output, logs.
    for (const p of ["notes/plan.md", "dist/app.js", "build/out.js", "logs/run.log"]) expect(b.has(p), p).toBe(true);
    expect(b.has("src/app.js")).toBe(true);
  });

  it("a file saved on both sides is never overwritten: it becomes a conflict", async () => {
    const project = new Project();
    const a = computer(project, "a");
    const b = computer(project, "b");
    a.write("x.txt", "one");
    await a.sync.sync({ settleMs: 0 });
    await b.sync.sync({ settleMs: 0 });
    a.write("x.txt", "A's version");
    b.write("x.txt", "B's version");
    await a.sync.sync({ settleMs: 0 });
    const report = await b.sync.sync({ settleMs: 0 });
    expect(report.conflicts.map((c) => c.path)).toEqual(["x.txt"]);
    expect(b.read("x.txt")).toBe("B's version");
  });
});
