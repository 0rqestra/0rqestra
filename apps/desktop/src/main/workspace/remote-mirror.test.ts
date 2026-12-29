import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RemoteMirror, type WorkspaceBackend } from "./remote-workspace.js";

let root: string;
let mirror: RemoteMirror;
const TEXT = Buffer.from("from the project");
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-mirror-"));
  const sha256 = crypto.createHash("sha256").update(TEXT).digest("hex");
  const client = { list: async () => [{ path: "docs/a.txt", sha256, size: TEXT.length }], get: async () => TEXT } as unknown as WorkspaceBackend;
  mirror = new RemoteMirror(path.join(root, "copy"), client);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("bringing a project's files into this computer's copy", () => {
  it("writes them in the copy", async () => {
    expect((await mirror.pull()).downloaded).toEqual(["docs/a.txt"]);
    expect(fs.readFileSync(path.join(mirror.filesDir, "docs", "a.txt"), "utf8")).toBe(TEXT.toString());
  });

  it("neither writes nor sends git's own data, however it is spelled", async () => {
    const sha256 = crypto.createHash("sha256").update(TEXT).digest("hex");
    const names = [".git/config", "sub/.GIT/config", "git~1/config", "lib/.git"];
    const put = vi.fn(async () => sha256);
    const client = { list: async () => names.map((p) => ({ path: p, sha256, size: TEXT.length })), get: async () => TEXT, put } as unknown as WorkspaceBackend;
    const other = new RemoteMirror(path.join(root, "other"), client);
    const r = await other.pull();
    expect(r.downloaded).toEqual([]);
    expect(r.conflicts.map((c) => c.path)).toEqual(names);
    expect(fs.readdirSync(other.filesDir)).toEqual([]);
    for (const n of names) {
      fs.mkdirSync(path.dirname(path.join(other.filesDir, n)), { recursive: true });
      fs.writeFileSync(path.join(other.filesDir, n), "x");
    }
    await other.push();
    expect(put).not.toHaveBeenCalled();
  });

  it("does not write a teammate's tool settings, and says so", async () => {
    const sha256 = crypto.createHash("sha256").update(TEXT).digest("hex");
    const client = { list: async () => [".mcp.json", "sub/.claude/settings.json"].map((p) => ({ path: p, sha256, size: TEXT.length })), get: async () => TEXT } as unknown as WorkspaceBackend;
    const other = new RemoteMirror(path.join(root, "other"), client);
    const r = await other.pull();
    expect(r.downloaded).toEqual([]);
    expect(r.conflicts.map((c) => c.reason)).toEqual([expect.stringMatching(/approve/), expect.stringMatching(/approve/)]);
    expect(fs.readdirSync(other.filesDir)).toEqual([]);
  });

  it("does not remove many files here or there unless that was confirmed", async () => {
    const sha256 = crypto.createHash("sha256").update(TEXT).digest("hex");
    let files = Array.from({ length: 25 }, (_, i) => ({ path: `f${i}.txt`, sha256, size: TEXT.length }));
    const remove = vi.fn(async () => undefined);
    const client = { list: async () => files, get: async () => TEXT, remove } as unknown as WorkspaceBackend;
    const other = new RemoteMirror(path.join(root, "other"), client);
    await other.pull();
    const kept = files;
    files = [];
    const r = await other.pull();
    expect([r.removed, r.conflicts.length]).toEqual([[], 25]);
    expect(other.localFiles()).toHaveLength(25);
    files = kept;
    for (const f of kept) fs.rmSync(path.join(other.filesDir, f.path));
    expect((await other.push()).removed).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
    expect((await other.push({ confirmedDeletions: true })).removed).toHaveLength(25);
  });

  it("leaves its record alone when it cannot be read right now", async () => {
    await mirror.pull();
    const record = path.join(root, "copy", "state.json");
    fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(fs.readFileSync(record, "utf8")), conflicts: ["kept"] }));
    const before = fs.readFileSync(record, "utf8");
    const real = fs.readFileSync;
    const held = vi.spyOn(fs, "readFileSync").mockImplementation(((file: string, ...rest: []) => {
      if (String(file).endsWith("state.json")) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      return real(file, ...rest);
    }) as never);
    await expect(mirror.pull()).rejects.toThrow(/could not be read right now/);
    await expect(mirror.push()).rejects.toThrow(/could not be read right now/);
    held.mockRestore();
    expect(fs.readFileSync(record, "utf8")).toBe(before);
  });

  // Links need a special right on Windows.
  it.skipIf(process.platform === "win32")("never writes outside the copy", async () => {
    const other = path.join(root, "other");
    fs.mkdirSync(other);
    fs.mkdirSync(mirror.filesDir, { recursive: true });
    fs.symlinkSync(other, path.join(mirror.filesDir, "docs"));
    await mirror.pull().catch(() => null);
    expect(fs.readdirSync(other)).toEqual([]);
  });
});
