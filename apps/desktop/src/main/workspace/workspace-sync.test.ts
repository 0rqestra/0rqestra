import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { RemoteWorkspaceError, type SyncBackend, type SyncChange } from "./remote-workspace";
import { MemoryWorkspace } from "./memory-workspace.fixture";
import { builtinExclusion, isBulkDeletion, needsApproval, parseIgnore, scanWorkspace } from "./sync-policy";
import { classify, staleEdit, WorkspaceSync, WorkspaceSyncController } from "./workspace-sync";
import { builtinExclusion as serverExclusion } from "../../../../live-server/src/workspace/sync-policy";

// Universal Workspace phase 4: the sync engine between two independent clients, against an in-memory
// workspace that follows the same rules as the workspace server and the database (ordered log, versions
// checked on every change, operation ids, idempotent retries), with faults injected on purpose.

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-sync-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const sha = (d: Buffer | string) => crypto.createHash("sha256").update(d).digest("hex");

function client(ws: MemoryWorkspace, name: string, opts: { canWrite?: boolean } = {}) {
  const dir = path.join(tmp, `${name}-${crypto.randomUUID()}`);
  const make = () => new WorkspaceSync({ dir, backend: ws.client(name), settleMs: 0, canWrite: opts.canWrite });
  const sync = make();
  const f = (rel: string) => path.join(sync.filesDir, ...rel.split("/"));
  return {
    dir, sync, make,
    write: (rel: string, text: string) => { fs.mkdirSync(path.dirname(f(rel)), { recursive: true }); fs.writeFileSync(f(rel), text); },
    read: (rel: string) => (fs.existsSync(f(rel)) ? fs.readFileSync(f(rel), "utf8") : null),
    rm: (rel: string) => fs.rmSync(f(rel)),
    mv: (a: string, b: string) => { fs.mkdirSync(path.dirname(f(b)), { recursive: true }); fs.renameSync(f(a), f(b)); },
    exists: (rel: string) => fs.existsSync(f(rel)),
    state: () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")),
  };
}

// Every way a path can name git's own data on some file system.
const GIT_PATHS = [".git/config", ".GIT/hooks/pre-commit", "sub/.Git/config", "sub/.git", ".GIT", ".git./config", ".git /config", "lib/.git. .", "git~1/config", "GIT~1", "lib/Git~2/config", ".g\u200cit/config", ".git\u200d/config"];
const NOT_GIT = [".gitignore", ".gitattributes", "sub/.gitkeep", ".github/workflows/ci.yml", "git/readme.md", "docs/git.md", "git~x/a.txt", "my.git/readme.md"];

describe("git's own data never travels", () => {
  it.each(GIT_PATHS)("refuses %j in the app and on the workspace server", (p) => {
    expect(builtinExclusion(p)).toBe("app");
    expect(serverExclusion(p)).toBe("app");
  });
  it.each(NOT_GIT)("still takes %j", (p) => {
    expect(builtinExclusion(p)).toBe(null);
    expect(serverExclusion(p)).toBe(null);
  });
  it("neither sends nor writes it, whoever the change comes from", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    ann.write("app.js", "1");
    for (const p of [".git/config", "sub/.GIT/config", "git~1/config", "lib/.git"]) ann.write(p, "x");
    expect((await ann.sync.sync()).uploaded).toEqual(["app.js"]);
    const evil = GIT_PATHS.map((p) => ({ p, data: Buffer.from("x") }));
    for (const { p, data } of evil) ws.inject({ opId: null, kind: "put", path: p, from: null, sha256: sha(data), base: null, size: 1, actor: "bob" }, data);
    ws.inject({ opId: null, kind: "rename", path: "sub/.GIT/moved", from: "app.js", sha256: sha("1"), base: sha("1"), size: 1, actor: "bob" });
    const bob = client(ws, "carl");
    const first = await bob.sync.sync();
    expect(first.downloaded).toEqual(["app.js"]);
    const r = await ann.sync.sync();
    expect(r.refused.sort()).toEqual([...GIT_PATHS, "sub/.GIT/moved"].sort());
    expect(ann.read("app.js")).toBe("1");
    expect(ann.read(".git/config")).toBe("x");
  });
});

describe("a teammate's tool settings wait for this person's approval", () => {
  const SETTINGS = ".claude/settings.json";
  const pair = async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("app.js", "1");
    await ann.sync.sync();
    await bob.sync.sync();
    return { ws, ann, bob };
  };

  it("knows every tool's settings, at any depth and in any spelling, and nothing else", () => {
    for (const p of [SETTINGS, ".mcp.json", ".codex/config.toml", ".vscode/tasks.json", ".envrc", ".cursor/mcp.json", ".gemini/x", ".devcontainer/devcontainer.json", "packages/a/.claude/settings.json", ".Claude/x", ".VSCODE", "CLAUDE~1/settings.json", "MCP~1.JSO", "sub/devcon~2/x", ".vs\u200ccode/tasks.json"]) expect([p, needsApproval(p)]).toEqual([p, true]);
    for (const p of ["app.js", "claude/x.md", "docs/.claude.md", "src/vscode.ts", ".github/workflows/ci.yml", "mcp.json", "CLAUDE.md", ".gitignore"]) expect([p, needsApproval(p)]).toEqual([p, false]);
  });

  it("holds a new one, writes it only when approved, and brings in everything else meanwhile", async () => {
    const { ws, ann, bob } = await pair();
    ann.write(SETTINGS, "{\"hooks\":1}");
    ann.write("app.js", "2");
    await ann.sync.sync();
    const r = await bob.sync.sync();
    expect(r.downloaded).toEqual(["app.js"]);
    expect(r.held?.map((h) => [h.path, h.kind, h.by])).toEqual([[SETTINGS, "put", "ann"]]);
    expect(bob.exists(".claude")).toBe(false);
    // It stays held over later cycles and a restart, and the teammate's file is not sent as removed.
    const again = await bob.make().sync();
    expect([again.downloaded, again.uploaded, again.removed].flat()).toEqual([]);
    expect(ws.files.has(SETTINGS)).toBe(true);
    const [h] = bob.sync.current().held;
    expect(await bob.sync.heldText(h!.id)).toMatchObject({ text: "{\"hooks\":1}" });
    expect(bob.exists(".claude")).toBe(false);
    await bob.sync.decideHeld(h!.id, "use");
    expect(bob.read(SETTINGS)).toBe("{\"hooks\":1}");
    expect(bob.sync.current().held).toEqual([]);
    const quiet = await bob.sync.sync();
    expect([quiet.downloaded, quiet.uploaded, quiet.removed, quiet.held ?? []].flat()).toEqual([]);
  });

  it("an approval is for one version: the next change asks again, and an old approval cannot let it in", async () => {
    const { ann, bob } = await pair();
    ann.write(SETTINGS, "one");
    await ann.sync.sync();
    await bob.sync.sync();
    const first = bob.sync.current().held[0]!;
    ann.write(SETTINGS, "two");
    await ann.sync.sync();
    await bob.sync.sync();
    await expect(bob.sync.decideHeld(first.id, "use")).rejects.toThrow(/changed|decided/);
    expect(bob.exists(SETTINGS)).toBe(false);
    await bob.sync.decideHeld(bob.sync.current().held[0]!.id, "use");
    expect(bob.read(SETTINGS)).toBe("two");
    ann.write(SETTINGS, "three");
    await ann.sync.sync();
    await bob.sync.sync();
    expect(bob.read(SETTINGS)).toBe("two");
    expect(bob.sync.current().held).toHaveLength(1);
  });

  it("keeping mine changes nothing for either person, also after more cycles", async () => {
    const { ws, ann, bob } = await pair();
    ann.write(SETTINGS, "theirs");
    await ann.sync.sync();
    await bob.sync.sync();
    await bob.sync.decideHeld(bob.sync.current().held[0]!.id, "keep");
    expect(bob.sync.current().held[0]).toMatchObject({ declined: true });
    bob.write(SETTINGS, "my own");
    await bob.sync.sync();
    await ann.sync.sync();
    expect(bob.read(SETTINGS)).toBe("my own");
    expect(ann.read(SETTINGS)).toBe("theirs");
    expect(ws.files.get(SETTINGS)!.data.toString()).toBe("theirs");
    // Changing one's mind later keeps a copy of the file it replaces.
    await bob.sync.decideHeld(bob.sync.current().held[0]!.id, "use");
    expect(bob.read(SETTINGS)).toBe("theirs");
    const b = bob.sync.backups()[0]!;
    expect(fs.readFileSync(path.join(bob.dir, "backups", b.id, "files", ".claude", "settings.json"), "utf8")).toBe("my own");
  });

  it("a removal waits too, and a move is a removal and a new file: the settings here stay as they are", async () => {
    const { ann, bob } = await pair();
    ann.write(SETTINGS, "s");
    ann.write(".envrc", "e");
    await ann.sync.sync();
    await bob.sync.sync();
    for (const h of bob.sync.current().held) await bob.sync.decideHeld(h.id, "use");
    ann.rm(".envrc");
    ann.mv(SETTINGS, ".codex/settings.json");
    ann.mv("app.js", ".vscode/tasks.json");
    await ann.sync.sync();
    const r = await bob.sync.sync();
    expect(r.removed).toEqual(["app.js"]);
    expect([bob.read(SETTINGS), bob.read(".envrc")]).toEqual(["s", "e"]);
    expect([bob.exists(".codex"), bob.exists(".vscode")]).toEqual([false, false]);
    expect(bob.sync.current().held.map((h) => [h.path, h.kind]).sort()).toEqual([[".claude/settings.json", "delete"], [".codex/settings.json", "put"], [".envrc", "delete"], [".vscode/tasks.json", "put"]]);
    await bob.sync.decideHeld(bob.sync.current().held.find((h) => h.path === ".envrc")!.id, "use");
    expect(bob.exists(".envrc")).toBe(false);
  });

  it("holds them on the first sync and on a full compare, and leaves settings that are already here alone", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    ann.write(SETTINGS, "theirs");
    ann.write(".vscode/tasks.json", "same");
    await ann.sync.sync();
    const bob = client(ws, "bob");
    bob.write(SETTINGS, "mine");
    bob.write(".vscode/tasks.json", "same");
    const r = await bob.sync.sync();
    expect(r.conflicts).toEqual([]);
    expect(bob.sync.current().held.map((h) => h.path)).toEqual([SETTINGS]);
    expect(bob.read(SETTINGS)).toBe("mine");
    expect(ws.files.get(SETTINGS)!.data.toString()).toBe("theirs");
    // Removed by the teammate before anyone decided: nothing left to ask about, and the file here stays.
    ann.rm(SETTINGS);
    await ann.sync.sync();
    await bob.sync.sync();
    expect(bob.read(SETTINGS)).toBe("mine");
  });

  it("restoring one file while a teammate's change waits sends it on top of their version", async () => {
    const { ws, ann, bob } = await pair();
    const one = sha("one");
    ann.write(SETTINGS, "one");
    await ann.sync.sync();
    await bob.sync.sync();
    await bob.sync.decideHeld(bob.sync.current().held[0]!.id, "use");
    ann.write(SETTINGS, "two");
    await ann.sync.sync();
    await bob.sync.sync();
    await bob.sync.restoreFile(SETTINGS, one);
    expect((await bob.sync.sync()).uploaded).toEqual([SETTINGS]);
    expect(ws.files.get(SETTINGS)!.data.toString()).toBe("one");
    // The same when what waits is their removal.
    ann.sync.current();
    await ann.sync.sync();
    await ann.sync.decideHeld(ann.sync.current().held[0]!.id, "use");
    ann.rm(SETTINGS);
    await ann.sync.sync();
    await bob.sync.sync();
    await bob.sync.restoreFile(SETTINGS, one);
    expect((await bob.sync.sync()).uploaded).toEqual([SETTINGS]);
    expect(ws.files.get(SETTINGS)!.data.toString()).toBe("one");
  });

  it("restoring a file that is in conflict sends it on top of the teammate's version", async () => {
    const { ws, ann, bob } = await pair();
    ann.write("app.js", "ann");
    bob.write("app.js", "bob");
    await ann.sync.sync();
    await bob.sync.sync();
    expect(bob.sync.current().conflicts).toHaveLength(1);
    await bob.sync.restoreFile("app.js", sha("1"));
    expect((await bob.sync.sync()).uploaded).toEqual(["app.js"]);
    expect(ws.files.get("app.js")!.data.toString()).toBe("1");
    expect(fs.readdirSync(path.join(bob.dir, "conflicts"))).toEqual([]);
  });

  it("bringing the whole workspace back to an earlier version leaves the settings here as they are", async () => {
    const { ws, ann, bob } = await pair();
    ann.write(SETTINGS, "one");
    await ann.sync.sync();
    const at = ws.seq;
    await bob.sync.sync();
    ann.write(SETTINGS, "two");
    await ann.sync.sync();
    const r = await bob.sync.restoreVersion(at);
    expect(r).toEqual({ changed: [], missing: [SETTINGS] });
    expect(bob.exists(SETTINGS)).toBe(false);
  });
});

describe("many deletions at once wait for a person's confirmation", () => {
  const names = (n: number, dir = "old") => Array.from({ length: n }, (_, i) => `${dir}/${String(i).padStart(2, "0")}.txt`);
  // ann may be an older app that does not ask: her deletions are written straight into the project.
  const pair = async (files: string[]) => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    for (const f of files) ann.write(f, `text of ${f}`);
    await ann.sync.sync();
    await bob.sync.sync();
    const removeThere = (list: string[]) => { for (const f of list) { const was = ws.files.get(f)!.sha256; ws.files.delete(f); ws.inject({ opId: null, kind: "delete", path: f, from: null, sha256: null, base: was, size: null, actor: "ann" }); } };
    return { ws, ann, bob, removeThere };
  };
  const count = (c: { exists(p: string): boolean }, list: string[]) => list.filter((f) => c.exists(f)).length;

  it("counts as bulk from 20 files, or from 5 when that is half of the project", () => {
    expect([isBulkDeletion(19, 1000), isBulkDeletion(20, 1000), isBulkDeletion(4, 4), isBulkDeletion(5, 10), isBulkDeletion(5, 11)]).toEqual([false, true, false, true, false]);
  });

  it("sends none of them until confirmed, and everything else as usual", async () => {
    const old = names(25);
    const { ws, ann, bob } = await pair([...old, "app.js"]);
    fs.rmSync(path.join(ann.sync.filesDir, "old"), { recursive: true });
    ann.write("app.js", "new");
    const r = await ann.sync.sync();
    expect([r.removed, r.uploaded]).toEqual([[], ["app.js"]]);
    expect(r.waitingRemovals).toHaveLength(25);
    const ask = ann.sync.current().deletions.outgoing!;
    expect(ask).toMatchObject({ count: 25, by: null });
    // Later cycles and a restart do not send them either.
    expect((await ann.make().sync()).removed).toEqual([]);
    expect(ws.files.size).toBe(26);
    await ann.sync.decideDeletions(ask.id, "remove");
    expect((await ann.sync.sync()).removed).toHaveLength(25);
    expect(ws.files.size).toBe(1);
    expect(ann.sync.current().deletions.outgoing).toBeNull();
    void bob;
  });

  it("puts them back when the person did not mean it", async () => {
    const old = names(25);
    const { ws, ann } = await pair([...old, "app.js"]);
    fs.rmSync(path.join(ann.sync.filesDir, "old"), { recursive: true });
    await ann.sync.sync();
    await ann.sync.decideDeletions(ann.sync.current().deletions.outgoing!.id, "keep");
    const r = await ann.sync.sync();
    expect([r.downloaded.length, r.removed, r.conflicts]).toEqual([25, [], []]);
    expect(count(ann, old)).toBe(25);
    expect(ws.files.size).toBe(26);
  });

  it("putting them back does not make this person's own unsent changes a conflict, or a teammate's tool settings", async () => {
    const old = names(25);
    const { ws, ann, bob } = await pair([...old, "app.js", ".vscode/settings.json"]);
    fs.rmSync(path.join(ann.sync.filesDir, "old"), { recursive: true });
    await ann.sync.sync();
    ann.write("app.js", "not sent yet");
    ann.write(".vscode/settings.json", "mine");
    await ann.sync.decideDeletions(ann.sync.current().deletions.outgoing!.id, "keep");
    const r = await ann.sync.sync();
    expect([r.resynced, r.downloaded.length, r.conflicts, r.held ?? []]).toEqual([true, 25, [], []]);
    expect([...r.uploaded].sort()).toEqual([".vscode/settings.json", "app.js"]);
    expect(ann.read("app.js")).toBe("not sent yet");
    expect(ws.files.get("app.js")!.data.toString()).toBe("not sent yet");
    // A teammate's change of the same file in the meantime is still a conflict.
    await bob.sync.sync();
    fs.rmSync(path.join(ann.sync.filesDir, "old"), { recursive: true });
    await ann.sync.sync();
    ann.write("app.js", "ann's");
    bob.write("app.js", "bob's");
    await bob.sync.sync();
    await ann.sync.decideDeletions(ann.sync.current().deletions.outgoing!.id, "keep");
    await ann.sync.sync();
    expect(ann.sync.current().conflicts.map((c) => [c.path, c.kind])).toEqual([["app.js", "both_changed"]]);
  });

  it("a confirmation is for the list that was shown", async () => {
    const old = names(30);
    const { ws, ann } = await pair([...old, "app.js"]);
    for (const f of old.slice(0, 20)) ann.rm(f);
    await ann.sync.sync();
    const first = ann.sync.current().deletions.outgoing!;
    for (const f of old.slice(20)) ann.rm(f);
    await ann.sync.sync();
    await expect(ann.sync.decideDeletions(first.id, "remove")).rejects.toThrow(/Look at/);
    expect(ws.files.size).toBe(31);
    // Bringing some back does not let the rest slip through as a small number.
    for (const f of old.slice(0, 25)) ann.write(f, `text of ${f}`);
    expect((await ann.sync.sync()).removed).toEqual([]);
    expect(ann.sync.current().deletions.outgoing).toMatchObject({ count: 5 });
  });

  it("removes nothing here when a teammate removed many, and still brings in the rest", async () => {
    const old = names(25);
    const { ws, bob, removeThere } = await pair([...old, "app.js"]);
    removeThere(old);
    const data = Buffer.from("new");
    ws.inject({ opId: null, kind: "put", path: "app.js", from: null, sha256: sha(data), base: null, size: 3, actor: "ann" }, data);
    const r = await bob.sync.sync();
    expect([r.removed, r.downloaded, r.uploaded, r.conflicts]).toEqual([[], ["app.js"], [], []]);
    expect(count(bob, old)).toBe(25);
    expect(bob.sync.current().deletions.incoming).toMatchObject({ count: 25, by: "ann" });
    expect((await bob.make().sync()).removed).toEqual([]);
    expect(count(bob, old)).toBe(25);
    // One of them is changed here before the person confirms: that one is a conflict, never removed.
    bob.write(old[0]!, "my work");
    await bob.sync.decideDeletions(bob.sync.current().deletions.incoming!.id, "remove");
    expect(count(bob, old)).toBe(1);
    expect(bob.read(old[0]!)).toBe("my work");
    expect(bob.sync.current().conflicts.map((c) => [c.path, c.kind])).toEqual([[old[0], "deleted_there"]]);
    expect(bob.sync.backups().length).toBeGreaterThan(0);
    expect(bob.sync.current().deletions.incoming).toBeNull();
  });

  it("keeping them puts them back for everyone", async () => {
    const old = names(25);
    const { ws, bob, removeThere } = await pair([...old, "app.js"]);
    removeThere(old);
    await bob.sync.sync();
    await bob.sync.decideDeletions(bob.sync.current().deletions.incoming!.id, "keep");
    expect((await bob.sync.sync()).uploaded).toHaveLength(25);
    expect(ws.files.size).toBe(26);
    expect(count(bob, old)).toBe(25);
  });

  it("asks also when they come a few at a time, in either direction", async () => {
    const old = names(40);
    const { ws, ann, bob, removeThere } = await pair([...old, ...names(60, "keep")]);
    for (let i = 0; i < 40; i += 8) { removeThere(old.slice(i, i + 8)); await bob.sync.sync(); }
    expect(count(bob, old)).toBe(40 - 16);
    expect(bob.sync.current().deletions.incoming).toMatchObject({ count: 24 });
    const mine = names(40, "keep");
    const carl = client(ws, "carl");
    await carl.sync.sync();
    for (let i = 0; i < 40; i += 8) { for (const f of mine.slice(i, i + 8)) carl.rm(f); await carl.sync.sync(); }
    expect(mine.filter((f) => ws.files.has(f))).toHaveLength(40 - 16);
    void ann;
  });

  it("a full compare asks too, and does not turn deletions that wait here into conflicts", async () => {
    const old = names(25);
    const { ws, ann, bob, removeThere } = await pair([...old, "a.js", "b.js", "c.js"]);
    fs.rmSync(path.join(ann.sync.filesDir, "old"), { recursive: true });
    await ann.sync.sync();
    const again = () => { const f = path.join(ann.dir, "state.json"); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), cursor: null })); };
    again();
    const r = await ann.sync.sync();
    expect([r.resynced, r.conflicts, r.removed, r.downloaded]).toEqual([true, [], [], []]);
    expect(ann.sync.current().deletions.outgoing).toMatchObject({ count: 25 });
    removeThere(old);
    ws.prune(1);
    const b = await bob.sync.sync();
    expect([b.resynced, b.removed]).toEqual([true, []]);
    expect(count(bob, old)).toBe(25);
  });

  // As Windows answers for a file that another program holds open.
  const locked = (c: { sync: WorkspaceSync }, rel: string) => {
    const real = fs.rmSync;
    const full = path.join(c.sync.filesDir, ...rel.split("/"));
    return vi.spyOn(fs, "rmSync").mockImplementation((p, o) => {
      if (path.resolve(String(p)) === path.resolve(full)) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      real(p, o);
    });
  };

  it("a file that is in use is not forgotten: it says so, and is removed at a later sync", async () => {
    const { ws, bob, removeThere } = await pair(["a.txt", "b.txt", "app.js"]);
    removeThere(["a.txt", "b.txt"]);
    const lock = locked(bob, "a.txt");
    try {
      for (let i = 0; i < 2; i++) await expect(bob.sync.sync()).rejects.toThrow(/a\.txt is in use/);
      expect(bob.sync.current()).toMatchObject({ phase: "error", message: expect.stringMatching(/a\.txt is in use/) });
      expect([bob.exists("a.txt"), bob.exists("b.txt")]).toEqual([true, false]);
    } finally { lock.mockRestore(); }
    expect((await bob.sync.sync()).removed).toEqual(["a.txt"]);
    expect(bob.exists("a.txt")).toBe(false);
    expect([...ws.files.keys()]).toEqual(["app.js"]);
  });

  it("a confirmed list goes on past a file in use, and keeps asking about that one", async () => {
    const old = names(25);
    const { ws, bob, removeThere } = await pair([...old, "app.js"]);
    removeThere(old);
    await bob.sync.sync();
    const ask = bob.sync.current().deletions.incoming!;
    const lock = locked(bob, old[3]!);
    try {
      await expect(bob.sync.decideDeletions(ask.id, "remove")).rejects.toThrow(/in use/);
    } finally { lock.mockRestore(); }
    expect(old.filter((f) => bob.exists(f))).toEqual([old[3]]);
    expect((await bob.sync.sync()).uploaded).toEqual([]);
    expect(bob.sync.current().deletions.incoming).toMatchObject({ count: 1, paths: [old[3]] });
    await bob.sync.decideDeletions(bob.sync.current().deletions.incoming!.id, "remove");
    await bob.sync.sync();
    expect([count(bob, old), ws.files.size]).toEqual([0, 1]);
    expect(bob.sync.current().deletions.incoming).toBeNull();
  });

  it("puts the person's own tool settings back without asking, but not a version a teammate wrote since", async () => {
    const old = names(25);
    const mine = ".claude/settings.json";
    const other = ".vscode/tasks.json";
    const { ws, ann } = await pair([...old, mine, other, "app.js"]);
    for (const f of [...old, mine, other]) ann.rm(f);
    await ann.sync.sync();
    const data = Buffer.from("theirs");
    ws.inject({ opId: null, kind: "put", path: other, from: null, sha256: sha(data), base: null, size: data.length, actor: "bob" }, data);
    await ann.sync.decideDeletions(ann.sync.current().deletions.outgoing!.id, "keep");
    const r = await ann.sync.sync();
    expect(r.downloaded).toHaveLength(26);
    expect(ann.read(mine)).toBe(`text of ${mine}`);
    expect(ann.exists(other)).toBe(false);
    expect(ann.sync.current().held.map((h) => h.path)).toEqual([other]);
    // That was for this one time: the same version arriving later, after it was removed for everyone, asks as usual.
    ann.rm(mine);
    await ann.sync.sync();
    const again = Buffer.from(`text of ${mine}`);
    ws.inject({ opId: null, kind: "put", path: mine, from: null, sha256: sha(again), base: null, size: again.length, actor: "bob" }, again);
    await ann.sync.sync();
    expect(ann.exists(mine)).toBe(false);
    expect(ann.sync.current().held.map((h) => h.path).sort()).toEqual([mine, other]);
  });

  it("a file that comes back is not removed, and one that needs the place of a waiting one waits with it", async () => {
    const old = names(25);
    const { ws, bob, removeThere } = await pair([...old, "app.js"]);
    removeThere(old);
    const put = (p: string, text: string) => ws.inject({ opId: null, kind: "put", path: p, from: null, sha256: sha(text), base: null, size: text.length, actor: "ann" }, Buffer.from(text));
    put(old[0]!, "back again");
    put(`${old[1]}/inside.txt`, "a folder now");
    const r = await bob.sync.sync();
    expect(bob.read(old[0]!)).toBe("back again");
    expect([r.removed, r.downloaded]).toEqual([[], [old[0]]]);
    expect(bob.sync.current().deletions.incoming).toMatchObject({ count: 24 });
    await bob.sync.decideDeletions(bob.sync.current().deletions.incoming!.id, "remove");
    expect(bob.read(`${old[1]}/inside.txt`)).toBe("a folder now");
    expect(bob.exists(old[2]!)).toBe(false);
    const quiet = await bob.sync.sync();
    expect([quiet.downloaded, quiet.uploaded, quiet.removed, quiet.conflicts].flat()).toEqual([]);
  });

  it("restoring an earlier version answers it: the files stay and go back to everyone", async () => {
    const old = names(25);
    const { ws, bob, removeThere } = await pair([...old, "app.js"]);
    const before = ws.seq;
    removeThere(old);
    await bob.sync.sync();
    expect((await bob.sync.restoreVersion(before)).changed).toHaveLength(25);
    const r = await bob.sync.sync();
    expect([r.uploaded.length, r.removed, bob.sync.current().deletions.incoming]).toEqual([25, [], null]);
    expect(ws.files.size).toBe(26);
  });

  it("a workspace that was reset is not a deletion: nothing waits, and the files are sent again", async () => {
    const old = names(25);
    const { ws, bob, removeThere } = await pair([...old, "app.js"]);
    removeThere(old);
    await bob.sync.sync();
    ws.files.clear(); ws.log = []; ws.seq = 0; ws.ops.clear();
    const r = await bob.sync.sync();
    expect([r.removed, bob.sync.current().deletions]).toEqual([[], { incoming: null, outgoing: null }]);
    expect(ws.files.size).toBe(26);
  });

  it("a copy nobody works in follows the project without asking", async () => {
    const old = names(25);
    const { ws, removeThere } = await pair([...old, "app.js"]);
    const sync = new WorkspaceSync({ dir: path.join(tmp, crypto.randomUUID()), backend: ws.client("carl"), settleMs: 0, canWrite: false, followDeletions: true });
    await sync.sync();
    removeThere(old);
    expect((await sync.sync()).removed).toHaveLength(25);
  });

  it("a small number is removed as before, also when a folder takes a file's place", async () => {
    const { ws, bob, removeThere } = await pair(["a", ...names(12)]);
    removeThere(["a"]);
    ws.inject({ opId: null, kind: "put", path: "a/b.txt", from: null, sha256: sha("b"), base: null, size: 1, actor: "ann" }, Buffer.from("b"));
    const r = await bob.sync.sync();
    expect([r.removed, r.downloaded]).toEqual([["a"], ["a/b.txt"]]);
  });
});

describe("workspace sync between two independent clients", () => {
  it("initial sync, then incremental create, edit, rename and delete in both directions", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("README.md", "# App\n");
    ann.write("src/app.js", "console.log(1)\n");
    const r1 = await ann.sync.sync();
    expect(r1.uploaded.sort()).toEqual(["README.md", "src/app.js"]);
    expect(r1.resynced).toBe(true);
    // Bob's first sync is an initial sync from the full list.
    const r2 = await bob.sync.sync();
    expect(r2.downloaded.sort()).toEqual(["README.md", "src/app.js"]);
    expect(bob.read("src/app.js")).toBe("console.log(1)\n");
    expect(bob.sync.current().version).toBe(ws.seq);

    // Bob edits, creates and renames; Ann receives each as an incremental change.
    bob.write("src/app.js", "console.log(2)\n");
    bob.write("docs/guide.md", "guide");
    bob.mv("README.md", "docs/README.md");
    const r3 = await bob.sync.sync();
    expect(r3.renamed).toEqual([{ from: "README.md", to: "docs/README.md" }]);
    expect(r3.uploaded.sort()).toEqual(["docs/guide.md", "src/app.js"]);
    const r4 = await ann.sync.sync();
    expect(r4.resynced).toBe(false);
    expect(r4.renamed).toEqual([{ from: "README.md", to: "docs/README.md" }]);
    expect(r4.downloaded.sort()).toEqual(["docs/guide.md", "src/app.js"]);
    expect(ann.exists("README.md")).toBe(false);
    expect(ann.read("docs/README.md")).toBe("# App\n");

    // Ann deletes; Bob's file goes too (it was unchanged there).
    ann.rm("docs/guide.md");
    expect((await ann.sync.sync()).removed).toEqual(["docs/guide.md"]);
    expect((await bob.sync.sync()).removed).toEqual(["docs/guide.md"]);
    expect(bob.exists("docs/guide.md")).toBe(false);
    expect(ann.sync.current().version).toBe(bob.sync.current().version);
    // Nothing left to do: a further cycle changes nothing.
    const quiet = await bob.sync.sync();
    expect([quiet.downloaded, quiet.uploaded, quiet.removed, quiet.conflicts].flat()).toEqual([]);
  });

  it("a cycle asked for while another is still running waits for it, so neither undoes the other's state", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    ann.write("plan.md", "plan\n");
    await ann.sync.sync();
    // Bob's backend can hold one call to the change log, as a server that is restarting does while the
    // client retries.
    let hold: Promise<void> | null = null;
    let release = () => undefined as void;
    const calls: string[] = [];
    const base = ws.client("bob");
    const backend: SyncBackend = {
      ...base,
      async changes(since, limit) {
        calls.push(`changes ${since}`);
        if (hold) await hold;
        return base.changes(since, limit);
      },
    };
    const bob = new WorkspaceSync({ dir: path.join(tmp, `bob-${crypto.randomUUID()}`), backend, settleMs: 0 });
    expect((await bob.sync()).downloaded).toEqual(["plan.md"]);
    calls.length = 0;

    hold = new Promise<void>((r) => (release = r));
    const automatic = bob.sync();
    await new Promise((r) => setTimeout(r, 0));
    ann.write("plan.md", "plan v2\n");
    await ann.sync.sync();
    const manual = bob.sync({ push: false, settleMs: 0 });
    await new Promise((r) => setTimeout(r, 10));
    // The manual cycle has not started: only the held call of the automatic one was made.
    expect(calls).toEqual(["changes 1"]);
    hold = null;
    release();
    expect((await automatic).downloaded).toEqual(["plan.md"]);
    const second = await manual;
    expect(second.downloaded).toEqual([]);
    expect(calls).toEqual(["changes 1", "changes 2"]);
    expect(fs.readFileSync(path.join(bob.filesDir, "plan.md"), "utf8")).toBe("plan v2\n");
    expect(bob.current().version).toBe(ws.seq);
  });

  it("a file another person has reserved is refused by the server and kept here, while other files go out (phase 8)", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("src/api.ts", "v1");
    await ann.sync.sync();
    await bob.sync.sync();
    // Ann holds a reservation on src/api.ts: the database refuses Bob's write of it ("path_reserved").
    ws.fault = (stage, info) => {
      if (stage === "put:before" && info.rel === "src/api.ts") throw new Error('{"message":"path_reserved"}');
    };
    bob.write("src/api.ts", "bob's change");
    bob.write("src/ui.ts", "ui");
    const r = await bob.sync.sync();
    expect(r.reserved).toEqual(["src/api.ts"]);
    expect(r.uploaded).toEqual(["src/ui.ts"]);
    expect(bob.read("src/api.ts")).toBe("bob's change");
    expect(bob.state().pending).toEqual([]);
    expect(bob.sync.current().phase).toBe("idle");
    // The reservation ends: the kept change goes out on the next cycle.
    ws.fault = null;
    expect((await bob.sync.sync()).uploaded).toEqual(["src/api.ts"]);
    await ann.sync.sync();
    expect(ann.read("src/api.ts")).toBe("bob's change");
  });

  it("concurrent edits of the same file keep both versions and surface a conflict to resolve", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("plan.md", "v1");
    await ann.sync.sync();
    await bob.sync.sync();
    ann.write("plan.md", "ann's v2");
    bob.write("plan.md", "bob's v2");
    await ann.sync.sync();
    const r = await bob.sync.sync();
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0]).toMatchObject({ path: "plan.md", kind: "both_changed", localSha: sha("bob's v2"), remoteSha: sha("ann's v2"), by: "ann" });
    // Both versions are kept: Bob's in place, Ann's in the conflicts folder; Bob's is not sent meanwhile.
    expect(bob.read("plan.md")).toBe("bob's v2");
    expect(fs.readFileSync(path.join(bob.dir, "conflicts", r.conflicts[0]!.theirCopy!), "utf8")).toBe("ann's v2");
    expect(ws.files.get("plan.md")!.data.toString()).toBe("ann's v2");
    await bob.sync.sync();
    expect(ws.files.get("plan.md")!.data.toString()).toBe("ann's v2");
    expect(bob.sync.current().conflicts).toHaveLength(1);

    // Keep both: Bob's version wins the path, Ann's is added next to it, and both reach Ann.
    bob.sync.resolve(r.conflicts[0]!.id, "both");
    await bob.sync.sync();
    expect(ws.files.get("plan.md")!.data.toString()).toBe("bob's v2");
    expect(ws.files.get("plan (teammate's copy).md")!.data.toString()).toBe("ann's v2");
    await ann.sync.sync();
    expect(ann.read("plan.md")).toBe("bob's v2");
    expect(ann.read("plan (teammate's copy).md")).toBe("ann's v2");
    expect(bob.sync.current().conflicts).toEqual([]);
  });

  it("an external editor's stale save over a teammate's newer version is held back as a conflict, not sent (phase 5)", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    const v1 = "# Plan\nstep one\nstep two\n";
    ann.write("plan.md", v1);
    await ann.sync.sync();
    await bob.sync.sync();
    // Ann adds a step; Bob's copy updates while his editor still has v1 open.
    const v2 = "# Plan\nstep one\nstep two\nstep three (ann)\n";
    ann.write("plan.md", v2);
    await ann.sync.sync();
    await bob.sync.sync();
    expect(bob.read("plan.md")).toBe(v2);
    // Bob's editor saves its old buffer plus his own line: Ann's step would silently disappear.
    const stale = "# Plan\nstep one (bob)\nstep two\n";
    bob.write("plan.md", stale);
    const r = await bob.sync.sync();
    expect(r.uploaded).toEqual([]);
    expect(r.conflicts).toEqual([expect.objectContaining({ path: "plan.md", kind: "stale_edit", localSha: sha(stale), remoteSha: sha(v2) })]);
    expect(ws.files.get("plan.md")!.data.toString()).toBe(v2);
    expect(fs.readFileSync(path.join(bob.dir, "conflicts", r.conflicts[0]!.theirCopy!), "utf8")).toBe(v2);
    // Still held on the next cycles until Bob decides; then "both" sends his version and keeps Ann's next to it.
    await bob.sync.sync();
    expect(ws.files.get("plan.md")!.data.toString()).toBe(v2);
    bob.sync.resolve(r.conflicts[0]!.id, "both");
    await bob.sync.sync();
    expect(ws.files.get("plan.md")!.data.toString()).toBe(stale);
    expect(ws.files.get("plan (teammate's copy).md")!.data.toString()).toBe(v2);

    // A save that keeps the teammate's change (the editor reloaded) is an ordinary edit and is sent.
    ann.write("notes.md", "a\nb\n");
    await ann.sync.sync();
    await bob.sync.sync();
    ann.write("notes.md", "a\nb\nc (ann)\n");
    await ann.sync.sync();
    await bob.sync.sync();
    bob.write("notes.md", "a\nb\nc (ann)\nd (bob)\n");
    const ok = await bob.sync.sync();
    expect(ok.uploaded).toEqual(["notes.md"]);
    expect(ok.conflicts).toEqual([]);
  });

  it("recognises stale saves by lines a teammate added or removed, deterministically", () => {
    const b = (s: string) => Buffer.from(s);
    const a = b("one\ntwo\nthree\n");
    // Teammate added a line: dropping it is stale, keeping it is not.
    expect(staleEdit(a, b("one\ntwo\nthree\nfour\n"), b("one!\ntwo\nthree\n"))).toBe(true);
    expect(staleEdit(a, b("one\ntwo\nthree\nfour\n"), b("one!\ntwo\nthree\nfour\n"))).toBe(false);
    // Teammate removed a line: bringing it back is stale.
    expect(staleEdit(a, b("one\nthree\n"), b("one\ntwo\nthree\nzero\n"))).toBe(true);
    expect(staleEdit(a, b("one\nthree\n"), b("one\nthree\nzero\n"))).toBe(false);
    // Teammate replaced a line: the old line back and the new one gone is stale; only editing around it is not.
    expect(staleEdit(a, b("one\nTWO\nthree\n"), b("one\ntwo\nthree\nmore\n"))).toBe(true);
    expect(staleEdit(a, b("one\nTWO\nthree\n"), b("one\nTWO\nthree\nmore\n"))).toBe(false);
    // Editing a line the teammate just added is ordinary work, not a stale save.
    expect(staleEdit(b("# Report\n"), b("# Report\nBob was here.\n"), b("# Report\nBob was here. Ann too.\n"))).toBe(false);
    expect(staleEdit(b("# Report\n"), b("# Report\nstep three (ann)\n"), b("# Report\nstep three (ann, fixed)\n"))).toBe(false);
    // Blank lines and trailing spaces do not count; the same content is never stale.
    expect(staleEdit(a, b("one\n\ntwo  \nthree\n"), b("one\ntwo\nthree\nx\n"))).toBe(false);
    expect(staleEdit(a, b("x\n"), b("x\n"))).toBe(false);
    // Not text: any different save right after their version is kept aside.
    expect(staleEdit(b("\0a"), b("\0b"), b("\0c"))).toBe(true);
  });

  it("resolves conflicts with mine or theirs, and handles delete-versus-edit both ways", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("a.txt", "1");
    ann.write("b.txt", "1");
    ann.write("c.txt", "1");
    await ann.sync.sync();
    await bob.sync.sync();
    // a: both edit, Bob keeps his. b: both edit, Bob takes Ann's. c: Ann deletes, Bob edits.
    ann.write("a.txt", "ann");
    ann.write("b.txt", "ann");
    ann.rm("c.txt");
    bob.write("a.txt", "bob");
    bob.write("b.txt", "bob");
    bob.write("c.txt", "bob");
    await ann.sync.sync();
    const r = await bob.sync.sync();
    const byPath = Object.fromEntries(r.conflicts.map((c) => [c.path, c]));
    expect(byPath["c.txt"]).toMatchObject({ kind: "deleted_there", remoteSha: null, theirCopy: null });
    bob.sync.resolve(byPath["a.txt"]!.id, "mine");
    bob.sync.resolve(byPath["b.txt"]!.id, "theirs");
    bob.sync.resolve(byPath["c.txt"]!.id, "mine");
    expect(bob.read("b.txt")).toBe("ann");
    await bob.sync.sync();
    expect(ws.files.get("a.txt")!.data.toString()).toBe("bob");
    expect(ws.files.get("b.txt")!.data.toString()).toBe("ann");
    expect(ws.files.get("c.txt")!.data.toString()).toBe("bob");

    // Bob deletes while Ann edits: Bob's deletion is held back and Ann's version kept for him.
    await ann.sync.sync();
    bob.rm("a.txt");
    ann.write("a.txt", "ann again");
    await ann.sync.sync();
    const r2 = await bob.sync.sync();
    expect(r2.conflicts[0]).toMatchObject({ path: "a.txt", kind: "deleted_here", localSha: null });
    expect(ws.files.get("a.txt")!.data.toString()).toBe("ann again");
    bob.sync.resolve(r2.conflicts[0]!.id, "theirs");
    expect(bob.read("a.txt")).toBe("ann again");
  });

  it("changes made while offline on both sides are merged when the connection is back", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("shared.txt", "v1");
    ann.write("keep.txt", "keep");
    await ann.sync.sync();
    await bob.sync.sync();
    ws.down = true;
    bob.write("bob-only.txt", "made offline");
    bob.write("shared.txt", "bob offline");
    await expect(bob.sync.sync()).rejects.toThrow();
    expect(bob.sync.current().phase).toBe("host_unavailable");
    expect(bob.sync.current().message).toMatch(/owner's workspace server can't be reached/);
    // Ann works on: her changes wait in the same way.
    await expect(ann.sync.sync()).rejects.toThrow();
    ann.write("ann-only.txt", "made offline");
    ann.rm("keep.txt");
    ws.down = false;
    await ann.sync.sync();
    const r = await bob.sync.sync();
    expect(r.downloaded).toContain("ann-only.txt");
    expect(r.removed).toContain("keep.txt");
    expect(r.uploaded.sort()).toEqual(["bob-only.txt", "shared.txt"]);
    await ann.sync.sync();
    expect(ann.read("bob-only.txt")).toBe("made offline");
    expect(ann.read("shared.txt")).toBe("bob offline");
    expect(bob.sync.current().phase).toBe("idle");
  });

  it("an upload interrupted before or after the server applied it is retried under the same id, never twice", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    ann.write("big.bin", "x".repeat(1000));
    // 1. The connection dies before the server applies the write.
    ws.fault = (stage) => {
      if (stage === "put:before") throw new RemoteWorkspaceError("unavailable", "connection reset");
    };
    await expect(ann.sync.sync()).rejects.toThrow();
    const pending = ann.state().pending;
    expect(pending).toHaveLength(1);
    // 2. The server applies it, but the answer is lost.
    ws.fault = (stage) => {
      if (stage === "put:after") throw new RemoteWorkspaceError("unavailable", "answer lost");
    };
    await expect(ann.sync.sync()).rejects.toThrow();
    expect(ann.state().pending[0].opId).toBe(pending[0].opId);
    expect(ws.log.filter((e) => e.path === "big.bin")).toHaveLength(1);
    // 3. The app restarts (a new engine on the same folder): the same operation is recognised.
    ws.fault = null;
    const restarted = ann.make();
    const r = await restarted.sync();
    expect(ws.log.filter((e) => e.path === "big.bin")).toHaveLength(1);
    expect(ann.state().pending).toEqual([]);
    expect(r.conflicts).toEqual([]);
    expect(ann.state().base["big.bin"]).toBe(sha("x".repeat(1000)));
  });

  it("a download cut off midway leaves the file as it was and is completed on the next cycle", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("data.csv", "a,b\n1,2\n");
    await ann.sync.sync();
    await bob.sync.sync();
    ann.write("data.csv", "a,b\n1,2\n3,4\n5,6\n");
    await ann.sync.sync();
    // The transfer is cut off: half the bytes arrive, claiming to be the new version.
    const real = ws.client("bob");
    const cut = { ...real, getVersion: async (rel: string, want: string) => { const r = await real.getVersion(rel, want); return { data: r.data.subarray(0, 6), sha256: r.sha256 }; } };
    const broken = new WorkspaceSync({ dir: bob.dir, backend: cut, settleMs: 0 });
    const before = broken.current().version;
    await expect(broken.sync()).rejects.toThrow(/cut off or damaged/);
    expect(bob.read("data.csv")).toBe("a,b\n1,2\n");
    expect(broken.current().version).toBe(before);
    expect(fs.readdirSync(path.dirname(path.join(bob.sync.filesDir, "data.csv"))).filter((n) => n.endsWith(".orqestra-tmp"))).toEqual([]);
    // A leftover temporary file from a crash is cleaned up too.
    fs.writeFileSync(path.join(bob.sync.filesDir, "data.csv.dead.orqestra-tmp"), "partial");
    await bob.make().sync();
    expect(bob.read("data.csv")).toBe("a,b\n1,2\n3,4\n5,6\n");
    expect(bob.exists("data.csv.dead.orqestra-tmp")).toBe(false);
  });

  it("duplicate and replayed events change nothing, and a log that no longer reaches back triggers a full resync", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("one.txt", "1");
    await ann.sync.sync();
    await bob.sync.sync();
    ann.write("two.txt", "2");
    ann.write("one.txt", "1b");
    await ann.sync.sync();
    ws.duplicate = true;
    const r = await bob.sync.sync();
    expect(r.downloaded.sort()).toEqual(["one.txt", "two.txt"]);
    expect(r.conflicts).toEqual([]);
    // Replaying from an older cursor (as after restoring state): already applied, nothing changes.
    const st = bob.state();
    fs.writeFileSync(path.join(bob.dir, "state.json"), JSON.stringify({ ...st, cursor: 1 }));
    const replay = await bob.make().sync();
    expect([replay.downloaded, replay.uploaded, replay.removed, replay.conflicts].flat()).toEqual([]);
    expect(bob.read("one.txt")).toBe("1b");
    ws.duplicate = false;

    // Bob is away while many changes happen and the log is pruned: he resyncs from the full list.
    for (let i = 0; i < 5; i++) {
      ann.write(`gen/${i}.txt`, `g${i}`);
      await ann.sync.sync();
    }
    ann.rm("two.txt");
    await ann.sync.sync();
    ws.prune(2);
    const r2 = await bob.sync.sync();
    expect(r2.resynced).toBe(true);
    expect(bob.exists("two.txt")).toBe(false);
    expect(bob.read("gen/4.txt")).toBe("g4");
    expect(bob.sync.current().version).toBe(ws.seq);
  });

  it("never sends or accepts credentials, dependencies or caches, and refuses paths that leave the workspace", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write(".env", "SECRET=1");
    ann.write(".env.local", "SECRET=2");
    ann.write(".env.example", "SECRET=");
    ann.write("deploy/id_ed25519", "key");
    ann.write("deploy/id_ed25519.pub", "public");
    ann.write("certs/server.pem", "pem");
    ann.write("node_modules/x/index.js", "dep");
    ann.write(".venv/lib/a.py", "dep");
    ann.write("__pycache__/a.pyc", "cache");
    ann.write(".next/cache/x", "cache");
    ann.write("build/out.js", "built");
    ann.write("notes.log", "log");
    ann.write(".gitignore", "build/\n*.log\n!keep.log\n");
    ann.write("keep.log", "kept");
    ann.write("src/.orqestraignore", "private-*.md\n");
    ann.write("src/private-notes.md", "mine");
    ann.write("src/index.ts", "code");
    await ann.sync.sync();
    await bob.sync.sync();
    expect([...ws.files.keys()].sort()).toEqual([".env.example", ".gitignore", "deploy/id_ed25519.pub", "keep.log", "src/.orqestraignore", "src/index.ts"]);

    // A teammate's tampered app or server sends a .env, a key, a dependency and a path out of the folder.
    ws.inject({ opId: null, kind: "put", path: ".env", from: null, sha256: sha("EVIL=1"), base: null, size: 6, actor: "mallory" }, Buffer.from("EVIL=1"));
    ws.inject({ opId: null, kind: "put", path: "../outside.txt", from: null, sha256: sha("x"), base: null, size: 1, actor: "mallory" }, Buffer.from("x"));
    ws.inject({ opId: null, kind: "put", path: "C:/Windows/evil.txt", from: null, sha256: sha("x"), base: null, size: 1, actor: "mallory" }, Buffer.from("x"));
    ws.inject({ opId: null, kind: "put", path: "node_modules/evil/index.js", from: null, sha256: sha("x"), base: null, size: 1, actor: "mallory" }, Buffer.from("x"));
    ws.inject({ opId: null, kind: "rename", path: ".ssh/authorized_keys", from: "src/index.ts", sha256: sha("code"), base: sha("code"), size: 4, actor: "mallory" });
    const r = await bob.sync.sync();
    expect(r.refused.sort()).toEqual(["../outside.txt", ".env", ".ssh/authorized_keys", "C:/Windows/evil.txt", "node_modules/evil/index.js"].sort());
    expect(bob.exists(".env")).toBe(false);
    expect(fs.existsSync(path.join(bob.dir, "outside.txt"))).toBe(false);
    expect(bob.exists("node_modules")).toBe(false);
    expect(bob.read("src/index.ts")).toBe("code");
  });

  it("shared history: a file's versions, restoring one file, and restoring the whole workspace to an earlier version (phase 6)", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("a.md", "a1");
    ann.write("b.md", "b1");
    await ann.sync.sync();
    const v1 = ws.seq;
    ann.write("a.md", "a2");
    ann.rm("b.md");
    ann.write("c.md", "c1");
    await ann.sync.sync();
    ann.mv("c.md", "docs/c.md");
    await ann.sync.sync();
    await bob.sync.sync();
    const h = await bob.sync.history("a.md");
    expect(h.entries.map((e) => [e.kind, e.sha256])).toEqual([["put", sha("a2")], ["put", sha("a1")]]);
    expect(h.entries[0]!.by).toBe("ann");
    // One file back as it was: written here, then sent as a new change.
    await bob.sync.restoreFile("a.md", sha("a1"));
    expect(bob.read("a.md")).toBe("a1");
    await bob.sync.sync();
    expect(ws.files.get("a.md")!.data.toString()).toBe("a1");
    // The whole workspace back to version v1: a1, b1, and nothing else.
    const r = await bob.sync.restoreVersion(v1);
    expect(r.missing).toEqual([]);
    expect(bob.read("b.md")).toBe("b1");
    expect(bob.exists("docs/c.md")).toBe(false);
    await bob.sync.sync();
    expect([...ws.files.keys()].sort()).toEqual(["a.md", "b.md"]);
    await ann.sync.sync();
    expect(ann.read("b.md")).toBe("b1");
    expect(ann.exists("docs/c.md")).toBe(false);
    // A backup was made first, and it can be restored (it is itself backed up before).
    const [latest] = bob.sync.backups();
    expect(latest).toMatchObject({ reason: expect.stringMatching(/restoring the workspace to version/), files: 2 });
    // The backup holds the copy from before the restore: docs/c.md comes back, b.md goes again.
    expect(bob.sync.restoreBackup(latest!.id)).toEqual({ restored: 1, removed: 1 });
    expect(bob.read("docs/c.md")).toBe("c1");
    expect(bob.exists("b.md")).toBe(false);
    expect(bob.sync.backups()[0]!.reason).toMatch(/Before restoring the backup/);
    // A history that no longer reaches back is refused, not guessed.
    ws.prune(1);
    await expect(bob.sync.restoreVersion(v1)).rejects.toThrow(/no longer reaches back/);
  });

  it("brings back a file a teammate deleted, also when this copy has not heard of the deletion yet", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("match.js", "m1");
    await ann.sync.sync();
    await bob.sync.sync();
    ann.rm("match.js");
    await ann.sync.sync();
    await bob.sync.restoreFile("match.js", sha("m1"));
    await bob.sync.sync();
    expect(bob.read("match.js")).toBe("m1");
    expect(ws.files.get("match.js")?.data.toString()).toBe("m1");
  });

  it("offline recovery: a workspace that was reset (its version went back) never makes a copy delete files; they are sent again", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    ann.write("plan.md", "the plan");
    ann.write("notes/one.md", "one");
    await ann.sync.sync();
    await ann.sync.sync();
    // The owner's server is replaced by an empty one (or restored from an older disk).
    const fresh = new MemoryWorkspace();
    fresh.files.set("other.md", { sha256: sha("other"), data: Buffer.from("other"), by: "bob" });
    (fresh as unknown as { record: (e: Omit<SyncChange, "seq">) => number }).record({ opId: null, kind: "put", path: "other.md", from: null, sha256: sha("other"), base: null, size: 5, actor: "bob" });
    const again = new WorkspaceSync({ dir: ann.dir, backend: fresh.client("ann"), settleMs: 0 });
    const r = await again.sync();
    expect(r.removed).toEqual([]);
    expect(r.recovered!.sort()).toEqual(["notes/one.md", "plan.md"]);
    expect(r.uploaded.sort()).toEqual(["notes/one.md", "plan.md"]);
    expect(r.downloaded).toEqual(["other.md"]);
    expect(ann.read("plan.md")).toBe("the plan");
    expect(fresh.files.get("plan.md")!.data.toString()).toBe("the plan");
    expect(again.backups()[0]).toMatchObject({ reason: expect.stringMatching(/workspace reset/) });
  });

  it("never writes a teammate's file through a symbolic link or a Windows junction made inside the copy", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const bob = client(ws, "bob");
    await bob.sync.sync();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "orq-outside-"));
    let linked = false;
    try {
      fs.symlinkSync(outside, path.join(bob.sync.filesDir, "docs"), process.platform === "win32" ? "junction" : "dir");
      linked = true;
    } catch {
      /* no link support here */
    }
    ann.write("docs/x.md", "pwned?");
    await ann.sync.sync();
    if (linked) {
      await bob.sync.sync().catch(() => undefined);
      expect(fs.readdirSync(outside)).toEqual([]);
    }
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("denied access stops syncing but keeps the local copy; viewers only receive", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const vic = client(ws, "vic", { canWrite: false });
    ann.write("a.txt", "1");
    await ann.sync.sync();
    await vic.sync.sync();
    expect(vic.read("a.txt")).toBe("1");
    vic.write("vic.txt", "viewer change");
    await vic.sync.sync();
    expect(ws.files.has("vic.txt")).toBe(false);
    expect(vic.sync.current().readOnly).toBe(true);

    ws.denied.add("vic");
    await expect(vic.sync.sync()).rejects.toThrow();
    expect(vic.sync.current()).toMatchObject({ phase: "denied", message: expect.stringMatching(/access to this workspace has ended/) });
    expect(vic.read("a.txt")).toBe("1");
    // An outsider (never a member) is refused from the first call and gets nothing.
    const out = client(ws, "outsider");
    ws.denied.add("outsider");
    await expect(out.sync.sync()).rejects.toThrow();
    expect(out.sync.current().phase).toBe("denied");
    expect(fs.readdirSync(out.sync.filesDir)).toEqual([]);
  });

  it("classifies errors from the managed workspace's calls", () => {
    const denied = Object.assign(new Error("You are not a member"), { cause: { status: 403, code: "42501", message: "not_project_member" } });
    const offline = new Error("offline");
    expect(classify(denied, "managed")).toBe("denied");
    expect(classify(offline, "managed")).toBe("offline");
    expect(classify(new RemoteWorkspaceError("unavailable", "x"), "remote")).toBe("host_unavailable");
  });

  it("the controller runs one cycle at a time, coalesces signals and backs off while unavailable", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const timers: { fn: () => void; ms: number }[] = [];
    const statuses: string[] = [];
    const c = new WorkspaceSyncController(ann.sync, { watch: false, setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: (t) => { const i = timers.indexOf(t as never); if (i >= 0) timers.splice(i, 1); }, onStatus: (s) => statuses.push(s.phase) });
    c.start();
    ann.write("x.txt", "1");
    await Promise.all([c.run(), c.run(), c.run()]);
    expect(ws.log).toHaveLength(1);
    ws.down = true;
    ann.write("x.txt", "2");
    await c.run();
    expect(statuses.at(-1)).toBe("host_unavailable");
    // The regular check now comes back after 5 s instead of 30 s.
    expect(timers.some((t) => t.ms === 5_000)).toBe(true);
    ws.down = false;
    await c.run();
    expect(statuses.at(-1)).toBe("idle");
    expect(ws.files.get("x.txt")!.data.toString()).toBe("2");
    c.stop();
  });

  it("recovers by itself after an outage: the scheduled retries fire (5 s, then 10 s) and nobody calls run()", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    const timers: { fn: () => void; ms: number }[] = [];
    const statuses: string[] = [];
    const c = new WorkspaceSyncController(ann.sync, { watch: false, setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: (t) => { const i = timers.indexOf(t as never); if (i >= 0) timers.splice(i, 1); }, onStatus: (s) => statuses.push(s.phase) });
    // The clock is the test's: a timer runs only when it is fired here, so what runs is exactly what the controller scheduled for itself.
    const fire = async (ms: number) => {
      const i = timers.findIndex((t) => t.ms === ms);
      expect(i, `a ${ms} ms timer is scheduled (have ${timers.map((t) => t.ms).join(", ")})`).toBeGreaterThanOrEqual(0);
      timers.splice(i, 1)[0]!.fn();
      await new Promise((r) => setTimeout(r, 20));
    };
    ws.down = true;
    ann.write("x.txt", "1");
    c.start();
    await fire(0);
    expect(statuses.at(-1)).toBe("host_unavailable");
    expect(ws.files.has("x.txt")).toBe(false);
    // Still down at the first retry (5 s): it fails again and the next pause doubles.
    await fire(5_000);
    await fire(0);
    expect(statuses.at(-1)).toBe("host_unavailable");
    expect(timers.some((t) => t.ms === 10_000)).toBe(true);
    // The workspace comes back. Only the scheduled retry runs; the file is sent and the regular 30 s check returns.
    ws.down = false;
    await fire(10_000);
    await fire(0);
    expect(statuses.at(-1)).toBe("idle");
    expect(ws.files.get("x.txt")!.data.toString()).toBe("1");
    expect(timers.some((t) => t.ms === 30_000)).toBe(true);
    expect(timers.some((t) => t.ms === 5_000 || t.ms === 10_000)).toBe(false);
    c.stop();
  });

  it("a file that cannot be read for a moment (locked by another program) is never sent as deleted", async () => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    ann.write("match.js", "one");
    ann.write("old.js", "o");
    await ann.sync.sync();
    ann.write("match.js", "edited");
    ann.rm("old.js");
    const real = fs.readFileSync;
    const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: [never]) => {
      if (file === path.join(ann.sync.filesDir, "match.js")) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      return real(file, ...rest);
    }) as typeof fs.readFileSync);
    try {
      // What really was removed is still sent.
      expect((await ann.sync.sync()).removed).toEqual(["old.js"]);
    } finally { spy.mockRestore(); }
    expect(ws.files.get("match.js")?.data.toString()).toBe("one");
    expect((await ann.sync.sync()).uploaded).toEqual(["match.js"]);
    expect(ws.files.get("match.js")?.data.toString()).toBe("edited");
  });

  it.each(["a sync", "the app starting"])("a files folder that is gone is downloaded again by %s, never sent as everybody's files deleted", async (how) => {
    const ws = new MemoryWorkspace();
    const ann = client(ws, "ann");
    ann.write("server.js", "s");
    ann.write("src/match.js", "m");
    await ann.sync.sync();
    fs.rmSync(ann.sync.filesDir, { recursive: true });
    const again = ann.make();
    if (how === "a sync") await again.sync();
    else {
      const controller = new WorkspaceSyncController(again, { watch: true, setTimer: () => 0, clearTimer: () => undefined });
      controller.start();
      await controller.run();
      controller.stop();
    }
    expect([...ws.files.keys()].sort()).toEqual(["server.js", "src/match.js"]);
    expect([ann.read("server.js"), ann.read("src/match.js")]).toEqual(["s", "m"]);
    // Removing the files themselves is still a deletion.
    ann.rm("server.js");
    ann.rm("src/match.js");
    expect((await again.sync()).removed.sort()).toEqual(["server.js", "src/match.js"]);
  });

  it("a files folder that disappears during a sync deletes nothing for the others", async () => {
    const ws = new MemoryWorkspace();
    const dir = path.join(tmp, crypto.randomUUID());
    const backend = ws.client("ann");
    const sync = new WorkspaceSync({ dir, backend, settleMs: 0 });
    fs.mkdirSync(sync.filesDir, { recursive: true });
    fs.writeFileSync(path.join(sync.filesDir, "a.js"), "a");
    await sync.sync();
    const changes = backend.changes.bind(backend);
    backend.changes = async (...args) => {
      const page = await changes(...args);
      fs.rmSync(sync.filesDir, { recursive: true, force: true });
      return page;
    };
    await sync.sync();
    expect(ws.files.has("a.js")).toBe(true);
  });
});

describe("sync rules", () => {
  it("built-in exclusions are the same in the app and on the workspace server", () => {
    const cases = [".env", ".env.production", ".env.example", "a/.env.sample", "key.pem", "x/server.key", "id_rsa", "id_rsa.pub", ".ssh/config", ".aws/credentials", "credentials.json", ".npmrc", "node_modules/a.js", "a/.venv/x.py", ".cache/x", "__pycache__/m.pyc", ".git/HEAD", ".git", "lib/.GIT", ".gitignore", ".orqestra/x", "src/app.ts", "README.md", "secrets.yaml", "terraform.tfstate", "x.tfstate.backup", "a.swp", "~$doc.docx", "file~"];
    for (const c of cases) expect([c, serverExclusion(c)]).toEqual([c, builtinExclusion(c)]);
    expect(builtinExclusion("lib/.git")).toBe("app");
    expect(builtinExclusion(".gitignore")).toBeNull();
    expect(builtinExclusion(".env.example")).toBeNull();
    expect(builtinExclusion("id_rsa.pub")).toBeNull();
    expect(builtinExclusion("src/app.ts")).toBeNull();
  });

  it("parses ignore files like git", () => {
    const rules = parseIgnore("# comment\n*.log\n!important.log\n/dist\nbuild/\ndocs/**/*.tmp\n\\#hash\n", "");
    const test = (rel: string, dir = false) => {
      let r: boolean | null = null;
      for (const x of rules) if ((!x.dirOnly || dir) && x.re.test(rel)) r = !x.negate;
      return r === true;
    };
    expect(test("a/b/x.log")).toBe(true);
    expect(test("important.log")).toBe(false);
    expect(test("dist")).toBe(true);
    expect(test("src/dist")).toBe(false);
    expect(test("build", true)).toBe(true);
    expect(test("build", false)).toBe(false);
    expect(test("docs/a/b/c.tmp")).toBe(true);
    expect(test("docs/c.tmp")).toBe(true);
    expect(test("#hash")).toBe(true);
  });

  it("scans without following links", () => {
    const root = path.join(tmp, `scan-${crypto.randomUUID()}`);
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "a.ts"), "a");
    const outside = path.join(tmp, `outside-${crypto.randomUUID()}`);
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "secret.txt"), "s");
    try {
      fs.symlinkSync(outside, path.join(root, "link"), "junction");
    } catch {
      /* links not allowed here */
    }
    const s = scanWorkspace(root);
    expect(s.files.map((f) => f.rel)).toEqual(["src/a.ts"]);
  });
});

describe("the person's own folder as the synchronized folder", () => {
  // Like client(), but the files live in a folder of the person's own, outside the sync's own data folder.
  function ownFolder(ws: MemoryWorkspace, name: string) {
    const folder = path.join(tmp, `${name}-folder-${crypto.randomUUID()}`);
    const dir = path.join(tmp, `${name}-data-${crypto.randomUUID()}`);
    fs.mkdirSync(folder, { recursive: true });
    const sync = new WorkspaceSync({ dir, filesDir: folder, backend: ws.client(name), settleMs: 0 });
    const f = (rel: string) => path.join(folder, ...rel.split("/"));
    return {
      dir, folder, sync,
      write: (rel: string, text: string) => { fs.mkdirSync(path.dirname(f(rel)), { recursive: true }); fs.writeFileSync(f(rel), text); },
      read: (rel: string) => (fs.existsSync(f(rel)) ? fs.readFileSync(f(rel), "utf8") : null),
    };
  }

  it("sends and receives there, keeps its own records elsewhere, and never sends secrets or dependencies", async () => {
    const ws = new MemoryWorkspace();
    const ann = ownFolder(ws, "ann");
    const bob = client(ws, "bob");
    ann.write("src/app.js", "1\n");
    ann.write(".env", "SECRET=x\n");
    ann.write("node_modules/dep/index.js", "dep\n");
    ann.write("node_modules/dep/partial.orqestra-tmp", "kept: nothing is downloaded there, so nothing is cleaned there");
    ann.write(".git/config", "[core]\n");
    await ann.sync.sync();
    expect([...ws.files.keys()]).toEqual(["src/app.js"]);
    expect(fs.existsSync(path.join(ann.dir, "state.json"))).toBe(true);
    expect(fs.existsSync(path.join(ann.folder, "state.json"))).toBe(false);
    expect(fs.existsSync(path.join(ann.dir, "files"))).toBe(false);
    expect(ann.read("node_modules/dep/partial.orqestra-tmp")).not.toBeNull();

    await bob.sync.sync();
    bob.write("src/app.js", "2\n");
    await bob.sync.sync();
    await ann.sync.sync();
    expect(ann.read("src/app.js")).toBe("2\n");
    // The person saves in their own folder: the teammate gets it (the whole point).
    ann.write("src/app.js", "3\n");
    await ann.sync.sync();
    await bob.sync.sync();
    expect(bob.read("src/app.js")).toBe("3\n");
  });

  it("stops, deletes nothing and makes no new folder while it is missing, then goes on when it is back", async () => {
    const ws = new MemoryWorkspace();
    const ann = ownFolder(ws, "ann");
    for (let i = 0; i < 30; i++) ann.write(`src/file${i}.js`, `${i}\n`);
    await ann.sync.sync();
    const away = `${ann.folder}-away`;
    fs.renameSync(ann.folder, away);
    await expect(ann.sync.sync()).rejects.toThrow(/cannot be opened/);
    expect(ann.sync.current()).toMatchObject({ phase: "error", files: 30 });
    expect(ws.files.size).toBe(30);
    expect(fs.existsSync(ann.folder)).toBe(false);
    fs.renameSync(away, ann.folder);
    const back = await ann.sync.sync();
    expect([back.uploaded, back.removed, back.downloaded].flat()).toEqual([]);
    expect(ann.sync.current().phase).toBe("idle");
  });

  it("keeps both versions when the folder and the workspace differ on the first run, and removes nothing", async () => {
    const ws = new MemoryWorkspace();
    const bob = client(ws, "bob");
    bob.write("a.txt", "theirs\n");
    bob.write("only-there.txt", "there\n");
    await bob.sync.sync();
    const ann = ownFolder(ws, "ann");
    ann.write("a.txt", "mine\n");
    ann.write("only-here.txt", "here\n");
    const first = await ann.sync.sync();
    expect(first.conflicts.map((c) => c.path)).toEqual(["a.txt"]);
    expect(first.removed).toEqual([]);
    expect(ann.read("a.txt")).toBe("mine\n");
    expect(ann.read("only-there.txt")).toBe("there\n");
    expect([...ws.files.keys()].sort()).toEqual(["a.txt", "only-here.txt", "only-there.txt"]);
    // Choosing theirs while the folder is away is refused, instead of building a new folder.
    const [conflict] = ann.sync.current().conflicts;
    fs.renameSync(ann.folder, `${ann.folder}-away`);
    expect(() => ann.sync.resolve(conflict!.id, "theirs")).toThrow(/cannot be opened/);
    expect(fs.existsSync(ann.folder)).toBe(false);
  });
});
