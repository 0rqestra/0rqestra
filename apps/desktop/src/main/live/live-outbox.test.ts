import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { LiveOutbox } from "./live-outbox";
import { tmpRoot } from "./live-sim.fixture";

const root = tmpRoot();
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
afterEach(() => vi.restoreAllMocks());

// A removal in the live copy reaches every teammate, so only a file that really is gone may be removed there.
function bridge(name: string) {
  const work = path.join(root, name, "work");
  const mirror = path.join(root, name, "mirror");
  fs.mkdirSync(path.join(work, "src"), { recursive: true });
  fs.writeFileSync(path.join(work, "src", "a.ts"), "a");
  fs.writeFileSync(path.join(work, "b.ts"), "b");
  const outbox = new LiveOutbox({ workDir: work, mirrorFiles: mirror, stateFile: path.join(root, name, "outbox.json") });
  expect(outbox.copyOnce().copied).toEqual(["b.ts", "src/a.ts"]);
  return { work, mirror, outbox, shared: (rel: string) => fs.existsSync(path.join(mirror, ...rel.split("/"))) };
}
const failing = (code: string) => Object.assign(new Error(code), { code });

describe("the bridge removes only what is gone from the working folder", () => {
  it("a deleted file is removed from the live copy", () => {
    const { work, outbox, shared } = bridge("deleted");
    fs.rmSync(path.join(work, "b.ts"));
    expect(outbox.copyOnce().removed).toEqual(["b.ts"]);
    expect(shared("b.ts")).toBe(false);
  });

  it("a file another program holds locked stays", () => {
    const { work, outbox, shared } = bridge("locked");
    const read = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: never[]) => {
      if (file === path.join(work, "b.ts")) throw failing("EBUSY");
      return read(file, ...rest);
    }) as typeof fs.readFileSync);
    expect(outbox.copyOnce().removed).toEqual([]);
    expect(shared("b.ts")).toBe(true);
  });

  it("a folder that cannot be listed right now keeps its files", () => {
    const { work, outbox, shared } = bridge("unlisted");
    const list = fs.readdirSync;
    vi.spyOn(fs, "readdirSync").mockImplementation(((dir: fs.PathLike, ...rest: never[]) => {
      if (dir === path.join(work, "src")) throw failing("EACCES");
      return list(dir, ...rest);
    }) as typeof fs.readdirSync);
    expect(outbox.copyOnce().removed).toEqual([]);
    expect(shared("src/a.ts")).toBe(true);
  });

  it("a working folder that is away (a drive that is not connected, a folder being moved) removes nothing", () => {
    const { work, outbox, shared } = bridge("away");
    fs.renameSync(work, `${work}-away`);
    expect(outbox.copyOnce().removed).toEqual([]);
    expect([shared("b.ts"), shared("src/a.ts")]).toEqual([true, true]);
    fs.renameSync(`${work}-away`, work);
    fs.rmSync(path.join(work, "b.ts"));
    expect(outbox.copyOnce().removed).toEqual(["b.ts"]);
  });

  it("a file that has grown past the size limit is reported, and the version teammates have stays", () => {
    const { work, outbox, shared } = bridge("grown");
    fs.truncateSync(path.join(work, "b.ts"), 25 * 1024 * 1024 + 1);
    expect(outbox.copyOnce()).toMatchObject({ removed: [], tooLarge: [{ path: "b.ts" }] });
    expect(shared("b.ts")).toBe(true);
  });
});

describe("what the bridge copied last time", () => {
  it("a record that cannot be read right now never lets a teammate's change be written over", () => {
    const { work, mirror, outbox } = bridge("held");
    fs.writeFileSync(path.join(mirror, "b.ts"), "a teammate's");
    fs.writeFileSync(path.join(work, "b.ts"), "mine");
    const real = fs.readFileSync;
    const held = vi.spyOn(fs, "readFileSync").mockImplementation(((file: string, ...rest: []) => {
      if (String(file).endsWith("outbox.json")) throw failing("EBUSY");
      return real(file, ...rest);
    }) as never);
    expect(() => outbox.copyOnce()).toThrow(/could not be read right now/);
    held.mockRestore();
    expect(fs.readFileSync(path.join(mirror, "b.ts"), "utf8")).toBe("a teammate's");
    expect(outbox.copyOnce().clashes).toEqual(["b.ts"]);
  });
});
