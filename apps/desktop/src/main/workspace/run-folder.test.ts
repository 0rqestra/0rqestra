import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshRunFolder } from "./run-folder.js";

// A team run's agents work in the app's own folder. In a cloud project the files live in the shared copy, so a
// computer that did not write them (or has an old version) gets them there before the team plans or starts.

let root: string;
let shared: string;
let run: string;
let record: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "orq-run-folder-"));
  shared = path.join(root, "shared");
  run = path.join(root, "run");
  record = path.join(root, "record", "p1.json");
  fs.mkdirSync(shared, { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const put = (folder: string, rel: string, content: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(folder, rel)), { recursive: true });
  fs.writeFileSync(path.join(folder, rel), content);
};
const read = (rel: string) => fs.readFileSync(path.join(run, rel), "utf8");
const has = (rel: string) => fs.existsSync(path.join(run, rel));
const refresh = (delivery?: (rel: string) => "pending" | "applied" | null) =>
  refreshRunFolder({ shared, run, record, ...(delivery ? { delivery } : {}) });

describe("bringing a shared project's files into the folder its team works in", () => {
  it("a computer that never worked on the project gets every file, without dependencies or secrets", () => {
    put(shared, "game/public/game.js", "draw();");
    put(shared, "game/public/plane.png", Buffer.from([0, 255, 1, 254]));
    put(shared, "node_modules/x/index.js", "x");
    put(shared, ".env", "KEY=1");
    refresh();
    expect(read("game/public/game.js")).toBe("draw();");
    expect([...fs.readFileSync(path.join(run, "game/public/plane.png"))]).toEqual([0, 255, 1, 254]);
    expect(has("node_modules")).toBe(false);
    expect(has(".env")).toBe(false);
  });

  it.skipIf(process.platform === "win32")("changes only the named file, whatever lies next to it in the folder", () => {
    const other = path.join(root, "other.txt");
    fs.writeFileSync(other, "untouched");
    fs.mkdirSync(run, { recursive: true });
    fs.symlinkSync(other, path.join(run, "a.txt.orqestra-tmp"));
    put(shared, "a.txt", "new");
    refresh();
    expect(fs.readFileSync(other, "utf8")).toBe("untouched");
    expect(read("a.txt")).toBe("new");
    expect(fs.lstatSync(path.join(run, "a.txt")).isFile()).toBe(true);
  });

  it("later changes and deletions by others follow", () => {
    put(shared, "a.js", "one");
    put(shared, "b.js", "old");
    refresh();
    put(shared, "a.js", "two");
    fs.rmSync(path.join(shared, "b.js"));
    refresh();
    expect(read("a.js")).toBe("two");
    expect(has("b.js")).toBe(false);
  });

  it("a record that cannot be read right now stops the refresh, and others' changes still come in afterwards", () => {
    put(shared, "a.js", "one");
    refresh();
    const before = fs.readFileSync(record, "utf8");
    put(shared, "a.js", "two");
    const real = fs.readFileSync;
    const held = vi.spyOn(fs, "readFileSync").mockImplementation(((file: string, ...rest: []) => {
      if (String(file) === record) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      return real(file, ...rest);
    }) as never);
    try { expect(() => refresh()).toThrow(/could not be read right now/); } finally { held.mockRestore(); }
    expect(fs.readFileSync(record, "utf8")).toBe(before);
    expect(refresh()).toEqual(["a.js"]);
    expect(read("a.js")).toBe("two");
  });

  it("a copy that stops halfway (a locked file, a full disk) never makes the files it did bring look changed here", () => {
    put(shared, "a.js", "one");
    put(shared, "b.js", "one");
    refresh();
    put(shared, "a.js", "two");
    put(shared, "b.js", "two");
    const copy = fs.copyFileSync;
    const spy = vi.spyOn(fs, "copyFileSync").mockImplementation((from, to, mode) => {
      if (String(from).endsWith("b.js")) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      copy(from, to, mode);
    });
    expect(() => refresh()).toThrow(/EBUSY/);
    spy.mockRestore();
    expect(read("a.js")).toBe("two");
    // The teammate goes on: both files still follow.
    put(shared, "a.js", "three");
    put(shared, "b.js", "three");
    refresh();
    expect([read("a.js"), read("b.js")]).toEqual(["three", "three"]);
  });

  it("a shared file that cannot be read for a moment still follows afterwards", () => {
    put(shared, "a.js", "one");
    refresh();
    const real = fs.readFileSync;
    const spy = vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: [never]) => {
      if (file === path.join(shared, "a.js")) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      return real(file, ...rest);
    }) as typeof fs.readFileSync);
    refresh();
    spy.mockRestore();
    put(shared, "a.js", "two");
    refresh();
    expect(read("a.js")).toBe("two");
  });

  it("an interrupted write of the record keeps the one from before", () => {
    put(shared, "a.js", "one");
    refresh();
    const write = fs.writeFileSync;
    const spy = vi.spyOn(fs, "writeFileSync").mockImplementation((file, data, options) => {
      write(file, String(data).slice(0, 5), options);
      throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    });
    expect(() => refresh()).toThrow(/ENOSPC/);
    spy.mockRestore();
    put(shared, "a.js", "two");
    refresh();
    expect(read("a.js")).toBe("two");
  });

  it("what the folder changed itself stays, and a delivery waiting for review is never touched", () => {
    put(shared, "mine.js", "one");
    put(shared, "waiting.js", "one");
    refresh();
    put(run, "mine.js", "my change");
    put(run, "waiting.js", "delivered, not applied");
    put(shared, "mine.js", "their change");
    put(shared, "waiting.js", "their change");
    refresh((rel) => (rel === "waiting.js" ? "pending" : null));
    expect(read("mine.js")).toBe("my change");
    expect(read("waiting.js")).toBe("delivered, not applied");
  });

  it("a file that was applied to the shared copy follows what others do to it afterwards", () => {
    put(shared, "game.js", "their newer version");
    put(run, "game.js", "what was applied here before");
    refresh((rel) => (rel === "game.js" ? "applied" : null));
    expect(read("game.js")).toBe("their newer version");
  });

  it("writes nothing through a link that leaves the folder", () => {
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(run, { recursive: true });
    fs.symlinkSync(outside, path.join(run, "lib"), "junction");
    put(shared, "lib/a.js", "x");
    put(shared, "ok.js", "y");
    refresh();
    expect(fs.existsSync(path.join(outside, "a.js"))).toBe(false);
    expect(read("ok.js")).toBe("y");
  });
});

// A teammate's file that reaches this computer while a team works here (runner.ts refreshFiles): it comes in, but the
// files the run works on stay its own and nothing is taken away under a running task.
describe("bringing in a teammate's files while a team works in the folder", () => {
  const during = (keep: (rel: string) => boolean = () => false) => refreshRunFolder({ shared, run, record, during: { keep } });

  it("brings in what is new or changed by others, and says which files", () => {
    put(shared, "game.js", "one");
    expect(refresh()).toEqual(["game.js"]);
    put(shared, "match.js", "teammate");
    put(shared, "game.js", "two");
    expect(during().sort()).toEqual(["game.js", "match.js"]);
    expect(read("match.js")).toBe("teammate");
    expect(during()).toEqual([]);
  });

  it("never replaces a file the run works on, and removes nothing until the next start", () => {
    put(shared, "render3d.js", "old");
    put(shared, "gone.js", "x");
    refresh();
    put(shared, "render3d.js", "teammate's version");
    fs.rmSync(path.join(shared, "gone.js"));
    expect(during((rel) => rel === "render3d.js")).toEqual([]);
    expect(read("render3d.js")).toBe("old");
    expect(has("gone.js")).toBe(true);
    // Before the next start, what others removed goes, and the teammate's version comes in.
    refresh();
    expect(has("gone.js")).toBe(false);
    expect(read("render3d.js")).toBe("teammate's version");
  });

  it("reads only the files that changed, and still sees a change that keeps a file's size and time", async () => {
    for (let i = 0; i < 20; i++) put(shared, `src/part${i % 2}/file${i}.js`, `file ${i}`);
    refresh();
    await new Promise((resolve) => setTimeout(resolve, 2100));
    during();
    const reads = vi.spyOn(fs, "readFileSync");
    const contentReads = () => reads.mock.calls.filter(([file]) => /file\d+\.js$/.test(String(file))).length;
    expect(during()).toEqual([]);
    expect(contentReads()).toBe(0);
    const file = path.join(shared, "src/part1/file3.js");
    const { atime, mtime } = fs.statSync(file);
    fs.writeFileSync(file, "FILE 3");
    fs.utimesSync(file, atime, mtime);
    expect(during()).toEqual(["src/part1/file3.js"]);
    expect(contentReads()).toBeLessThanOrEqual(2);
    expect(read("src/part1/file3.js")).toBe("FILE 3");
    reads.mockRestore();
  });

  it("leaves a folder that is a link out of the project alone", () => {
    const outside = path.join(root, "outside");
    put(outside, "a.js", "theirs");
    fs.mkdirSync(run, { recursive: true });
    fs.symlinkSync(outside, path.join(run, "linked"), "junction");
    put(shared, "linked/a.js", "shared");
    put(shared, "linked/new.js", "shared");
    expect(refresh()).toEqual([]);
    expect(fs.readFileSync(path.join(outside, "a.js"), "utf8")).toBe("theirs");
    expect(fs.readdirSync(outside)).toEqual(["a.js"]);
  });
});
