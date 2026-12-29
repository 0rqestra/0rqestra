import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CloudTransport } from "./cloud-transport";
import { AppliedState, applyIncoming, previewIncoming, type Choice } from "./apply-incoming";
import { ApplyService } from "./apply-service";
import type { IncomingSet } from "./transport";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "apply-")); dirs.push(d); return d; };
const put = (root: string, rel: string, data: string | Buffer = "x") => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), data); };
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const has = (root: string, rel: string) => fs.existsSync(path.join(root, rel));
const sha = (s: string | Buffer) => crypto.createHash("sha256").update(s).digest("hex");
const incoming = (files: Record<string, string | Buffer>, base: Record<string, string | null> = {}): IncomingSet => ({ source: "live-copy", files: Object.entries(files).map(([p, d]) => ({ path: p, theirs: async () => Buffer.from(d), base: base[p] ?? null })) });

function setup() {
  const folder = tmp();
  const area = tmp();
  const applied = new AppliedState(path.join(area, "applied.json"));
  const backupDir = path.join(area, "backup");
  const run = async (set: IncomingSet, choices: Record<string, Choice>) => {
    const preview = await previewIncoming(folder, set, applied);
    return { preview, result: await applyIncoming({ folder, set, preview, choices, applied, backupDir, now: () => 1_000 }) };
  };
  return { folder, applied, backupDir, run };
}

describe("the preview: what would change, and nothing written", () => {
  it("tells new, changed, same and conflicting files apart, with a diff, and writes nothing", async () => {
    const s = setup();
    put(s.folder, "a/same.txt", "one"); put(s.folder, "a/old.txt", "v1"); put(s.folder, "a/mine.txt", "my edit"); put(s.folder, "a/unknown.txt", "different");
    const set = incoming({ "a/new.txt": "n", "a/same.txt": "one", "a/old.txt": "v2", "a/mine.txt": "theirs", "a/unknown.txt": "theirs2" }, { "a/old.txt": sha("v1"), "a/mine.txt": sha("v0") });
    const p = await previewIncoming(s.folder, set, s.applied);
    expect(Object.fromEntries(p.map((f) => [f.path, f.state]))).toEqual({ "a/new.txt": "new", "a/same.txt": "same", "a/old.txt": "changed", "a/mine.txt": "conflict", "a/unknown.txt": "conflict" });
    expect(p.find((f) => f.path === "a/old.txt")!.diff).toMatchObject({ added: 1, removed: 1, binary: false });
    expect(p.find((f) => f.path === "a/same.txt")!.diff).toBeUndefined();
    expect(read(s.folder, "a/old.txt")).toBe("v1");
    expect(has(s.folder, "a/new.txt")).toBe(false);
  });
});

describe("applying: only what was chosen, and never over a local change by accident", () => {
  it("applies new and unchanged-here files after the click, keeps a backup of what it replaced, and remembers what it applied", async () => {
    const s = setup();
    put(s.folder, "a/old.txt", "v1");
    const set = incoming({ "a/new.txt": "n", "a/old.txt": "v2", "a/left.txt": "l" }, { "a/old.txt": sha("v1") });
    const { result } = await s.run(set, { "a/new.txt": "theirs", "a/old.txt": "theirs" });
    expect(result.applied.sort()).toEqual(["a/new.txt", "a/old.txt"]);
    expect(read(s.folder, "a/new.txt")).toBe("n");
    expect(read(s.folder, "a/old.txt")).toBe("v2");
    expect(has(s.folder, "a/left.txt")).toBe(false);
    expect(fs.readFileSync(path.join(result.backup!, "a", "old.txt"), "utf8")).toBe("v1");
    const again = await previewIncoming(s.folder, set, s.applied);
    expect(again.map((f) => f.state)).toEqual(["same", "same", "new"]);
  });

  it("a conflict writes nothing unless chosen: not choosing and Keep mine leave the file; Use theirs backs up first; Keep both writes a copy beside it", async () => {
    const s = setup();
    put(s.folder, "a/hero.txt", "my hat");
    const set = incoming({ "a/hero.txt": "their hat" }, { "a/hero.txt": sha("older") });
    expect((await s.run(set, {})).result).toMatchObject({ applied: [], keptMine: [] });
    expect(read(s.folder, "a/hero.txt")).toBe("my hat");
    expect((await s.run(set, { "a/hero.txt": "mine" })).result.keptMine).toEqual(["a/hero.txt"]);
    expect(read(s.folder, "a/hero.txt")).toBe("my hat");
    const both = (await s.run(set, { "a/hero.txt": "both" })).result;
    expect(both.keptBoth).toEqual([{ path: "a/hero.txt", copy: "a/hero.shared.txt" }]);
    expect(read(s.folder, "a/hero.txt")).toBe("my hat");
    expect(read(s.folder, "a/hero.shared.txt")).toBe("their hat");
    expect((await s.run(set, { "a/hero.txt": "both" })).result.keptBoth[0]!.copy).toBe("a/hero.shared-2.txt");
    const theirs = (await s.run(set, { "a/hero.txt": "theirs" })).result;
    expect(theirs.applied).toEqual(["a/hero.txt"]);
    expect(read(s.folder, "a/hero.txt")).toBe("their hat");
    expect(fs.readFileSync(path.join(theirs.backup!, "a", "hero.txt"), "utf8")).toBe("my hat");
  });

  it("does not write a file that changed in this folder after the diff was shown", async () => {
    const s = setup();
    put(s.folder, "a/doc.txt", "v1");
    const set = incoming({ "a/doc.txt": "v2" }, { "a/doc.txt": sha("v1") });
    const preview = await previewIncoming(s.folder, set, s.applied);
    put(s.folder, "a/doc.txt", "typed meanwhile");
    const r = await applyIncoming({ folder: s.folder, set, preview, choices: { "a/doc.txt": "theirs" }, applied: s.applied, backupDir: s.backupDir });
    expect(r.stale).toEqual(["a/doc.txt"]);
    expect(read(s.folder, "a/doc.txt")).toBe("typed meanwhile");
  });

  it.skipIf(process.platform === "win32")("works when the project folder is reached through a link (like /var on macOS), and still refuses a link inside the project", async () => {
    const real = tmp(); const outside = tmp();
    const viaLink = path.join(tmp(), "project");
    fs.symlinkSync(real, viaLink, "dir");
    const area = tmp();
    const applied = new AppliedState(path.join(area, "applied.json"));
    fs.symlinkSync(outside, path.join(real, "out"), "dir");
    const set = incoming({ "a/x.txt": "x", "out/y.txt": "y" });
    const preview = await previewIncoming(viaLink, set, applied);
    const r = await applyIncoming({ folder: viaLink, set, preview, choices: { "a/x.txt": "theirs", "out/y.txt": "theirs" }, applied, backupDir: path.join(area, "b") });
    expect(r.applied).toEqual(["a/x.txt"]);
    expect(r.refused.map((f) => f.path)).toEqual(["out/y.txt"]);
    expect(has(outside, "y.txt")).toBe(false);
  });

  it("keeps binary files byte for byte", async () => {
    const s = setup();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 1, 2, 0, 128]);
    await s.run({ source: "live-copy", files: [{ path: "a/hat.png", theirs: async () => png, base: null }] }, { "a/hat.png": "theirs" });
    expect(fs.readFileSync(path.join(s.folder, "a/hat.png")).equals(png)).toBe(true);
  });
});

describe("what is never taken", () => {
  it("never writes a secret, a key, .git, an unsafe path or a file over 25 MB into anyone's folder, even when asked to", async () => {
    const s = setup();
    const set = incoming({
      "a/.env": "TOKEN=abc123456789", "a/id_rsa": "-----BEGIN OPENSSH PRIVATE KEY-----\nabc", "a/credentials.json": "{}", "a/notes-secret.json": "{}",
      "a/readme.txt": "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----", "a/.git/config": "[core]", "a/.GIT": "gitdir: x", "git~1/config": "[core]", "a/node_modules/x/i.js": "x",
      "../evil.txt": "x", "C:\\Users\\me\\x.txt": "x", "/home/me/y.txt": "x", "a/ok.txt": "fine",
    });
    set.files.push({ path: "a/huge.bin", theirs: async () => Buffer.alloc(26 * 1024 * 1024), base: null });
    const all = Object.fromEntries(set.files.map((f) => [f.path, "theirs" as Choice]));
    const { preview, result } = await s.run(set, all);
    expect(result.applied).toEqual(["a/ok.txt"]);
    expect(preview.filter((f) => f.state === "refused").length).toBe(set.files.length - 1);
    for (const f of [".env", "id_rsa", "credentials.json", "notes-secret.json", "readme.txt", ".git/config", "node_modules/x/i.js", "huge.bin"]) expect(has(s.folder, `a/${f}`), f).toBe(false);
    expect(has(path.dirname(s.folder), "evil.txt")).toBe(false);
    expect(fs.readdirSync(s.folder)).toEqual(["a"]);
  });

  it("marks tool settings, and writes them only when the person picked exactly that file", async () => {
    const s = setup();
    const set = incoming({ ".claude/settings.json": "{}", "a/ok.txt": "fine" });
    const { preview, result } = await s.run(set, { "a/ok.txt": "theirs" });
    expect(preview.map((f) => [f.path, f.settings === true])).toEqual([[".claude/settings.json", true], ["a/ok.txt", false]]);
    expect(preview[0]!.why).toMatch(/start programs/);
    expect(result.applied).toEqual(["a/ok.txt"]);
    expect(has(s.folder, ".claude")).toBe(false);
  });

  it("reads a Windows-style path (backslashes) as the same file, and refuses a folder where a file belongs", async () => {
    const s = setup();
    fs.mkdirSync(path.join(s.folder, "a", "blocked.txt"), { recursive: true });
    const { result, preview } = await s.run(incoming({ "characters\\hero.txt": "hat", "a/blocked.txt": "x" }), { "characters/hero.txt": "theirs", "a/blocked.txt": "theirs" });
    expect(result.applied).toEqual(["characters/hero.txt"]);
    expect(read(s.folder, "characters/hero.txt")).toBe("hat");
    expect(preview.find((f) => f.path === "a/blocked.txt")).toMatchObject({ state: "refused" });
  });
});

describe("the apply service and the live copy as a source", () => {
  it("applies only a preview it made, once, and only the paths and choices it knows", async () => {
    let now = 1_000;
    const s = setup();
    const svc = new ApplyService(() => now);
    const set = incoming({ "a/x.txt": "x", "a/y.txt": "y" });
    const { id, files } = await svc.prepare({ folder: s.folder, set, applied: s.applied, backupDir: s.backupDir });
    expect(files).toHaveLength(2);
    await expect(svc.apply("made-up", {})).rejects.toThrow(/again/);
    const r = await svc.apply(id, { "a/x.txt": "theirs", "not/in/preview.txt": "theirs", "a/y.txt": "delete-everything" });
    expect(r.applied).toEqual(["a/x.txt"]);
    expect(has(s.folder, "a/y.txt")).toBe(false);
    await expect(svc.apply(id, {})).rejects.toThrow(/again/);
    const second = await svc.prepare({ folder: s.folder, set, applied: s.applied, backupDir: s.backupDir });
    now += 11 * 60_000;
    await expect(svc.apply(second.id, {})).rejects.toThrow(/again/);
  });

  it("the live copy gives the area's files only, and refuses without Cloud or a folder", async () => {
    const mirror = tmp(); const work = tmp();
    put(mirror, "characters/hero.txt", "hat"); put(mirror, "characters/.env", "TOKEN=x"); put(mirror, "map/level.txt", "m");
    const deps = { workDir: work, mirrorFiles: mirror, stateFile: path.join(tmp(), "s.json"), unavailable: null, freeBytes: null, upload: async () => ({ uploaded: [], conflicts: [], full: null }) };
    const set = await new CloudTransport(deps).incoming({ paths: ["characters/"] });
    expect(set.files.map((f) => f.path)).toEqual(["characters/hero.txt"]);
    expect((await set.files[0]!.theirs()).toString()).toBe("hat");
    await expect(new CloudTransport({ ...deps, receiveBlocked: "needs Cloud" }).incoming({ paths: ["characters/"] })).rejects.toThrow(/needs Cloud/);
    await expect(new CloudTransport({ ...deps, workDir: null }).incoming({ paths: ["characters/"] })).rejects.toThrow(/no folder/);
  });

  it("has no git, no command, no model and no agent path in its code", () => {
    for (const f of ["apply-incoming.ts", "apply-service.ts"]) {
      const code = fs.readFileSync(path.join(__dirname, f), "utf8").split("\n").filter((l) => /^\s*import /.test(l)).join("\n");
      expect(code, f).not.toMatch(/child_process|\/github\/|access\/git|providers\/|\/team\/|tool-engine|agent/);
    }
  });
});

describe("what a source cannot or will not list", () => {
  it("shows a file the source refused to read as too large, and counts files it left out or this step cannot list", async () => {
    const s = setup();
    const huge = { path: "a/huge.bin", base: null, theirs: async () => { throw Object.assign(new Error("big"), { code: "too_large" }); } };
    const broken = { path: "a/broken.txt", base: null, theirs: async () => { throw new Error("gone"); } };
    const many = Array.from({ length: 201 }, (_, i) => ({ path: `b/f${i}.txt`, base: null, theirs: async () => Buffer.from(`f${i}`) }));
    const preview = await previewIncoming(s.folder, { source: "share-branch", files: [huge, broken, ...many], omitted: 3 }, s.applied);
    expect(preview.find((f) => f.path === "a/huge.bin")).toMatchObject({ state: "refused", why: "Over 25 MB: files this large are never shared." });
    expect(preview.find((f) => f.path === "a/broken.txt")).toMatchObject({ state: "refused", why: "The file could not be read." });
    // 203 files were given (the step lists 200) and 3 more were left out by the source: 6 are not listed, and the last line says so.
    expect(preview.at(-1)).toMatchObject({ path: "6 more files", state: "refused", why: expect.stringMatching(/Only the first 200 files are listed/) });
    expect(preview).toHaveLength(201);
  });
});

describe("a teammate's file with a name Windows cannot hold", () => {
  it.skipIf(process.platform === "win32")("is brought in on macOS and Linux, also over an older one and as a copy beside it", async () => {
    const s = setup();
    put(s.folder, "a/Old?.md", "v1"); put(s.folder, "a/Mine?.md", "mine");
    const set = incoming({ "a/Why?.md": "why", "a/Old?.md": "v2", "a/Mine?.md": "theirs" }, { "a/Old?.md": sha("v1") });
    const { result } = await s.run(set, { "a/Why?.md": "theirs", "a/Old?.md": "theirs", "a/Mine?.md": "both" });
    expect(result.refused).toEqual([]);
    expect([read(s.folder, "a/Why?.md"), read(s.folder, "a/Old?.md"), read(s.folder, "a/Mine?.md"), read(s.folder, "a/Mine?.shared.md")]).toEqual(["why", "v2", "mine", "theirs"]);
  });

  it.runIf(process.platform === "win32")("is refused on Windows, and nothing is written", async () => {
    const s = setup();
    const { result } = await s.run(incoming({ "Why?.md": "why" }), { "Why?.md": "theirs" });
    expect(result.refused.map((r) => r.path)).toEqual(["Why?.md"]);
    expect(fs.readdirSync(s.folder)).toEqual([]);
  });
});
