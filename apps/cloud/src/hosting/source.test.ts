import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HostingError } from "./controller";
import { StorageHostingSource, type StorageLike } from "./source";

const OWNER = "00000000-0000-4000-8000-0000000000aa";

describe("where a deploy gets its files", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "orq-source-"));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const store = (files: Record<string, string | Buffer>): StorageLike & { got: string[] } => ({
    got: [],
    list(prefix) {
      return Promise.resolve(Object.keys(files).filter((k) => k.startsWith(prefix)));
    },
    get(key) {
      this.got.push(key);
      const f = files[key];
      return Promise.resolve(f === undefined ? null : Buffer.from(f));
    },
  } as StorageLike & { got: string[] });

  it("copies the project's own files, and not its dependencies or its history", async () => {
    const s = store({ [`${OWNER}/padel/index.html`]: "<h1>", [`${OWNER}/padel/src/a.js`]: "a", [`${OWNER}/padel/node_modules/x/i.js`]: "x", [`${OWNER}/padel/.git/config`]: "x" });
    await new StorageHostingSource(s).pull(OWNER, "padel", tmp);
    expect(fs.readFileSync(path.join(tmp, "src/a.js"), "utf8")).toBe("a");
    expect(fs.existsSync(path.join(tmp, "node_modules"))).toBe(false);
    expect(fs.existsSync(path.join(tmp, ".git"))).toBe(false);
    expect(s.got).not.toContain(`${OWNER}/padel/node_modules/x/i.js`);
  });

  it("never reads another project's files, even one whose name starts the same, and never writes outside the folder", async () => {
    const s = store({ [`${OWNER}/padel/a.txt`]: "a", [`${OWNER}/padel2/other.txt`]: "o", [`${OWNER}/padel/../x/evil.txt`]: "e", [`${OWNER}/padel//double.txt`]: "d", [`${OWNER}/padel/a\\b.txt`]: "b" });
    await new StorageHostingSource(s).pull(OWNER, "padel", tmp);
    expect(fs.readdirSync(tmp)).toEqual(["a.txt"]);
    expect(s.got).toEqual([`${OWNER}/padel/a.txt`]);
  });

  it("refuses a project that is too big or has too many files, and says there is nothing to host when it is empty", async () => {
    const big = store({ [`${OWNER}/padel/a`]: "x".repeat(20), [`${OWNER}/padel/b`]: "x".repeat(20) });
    await expect(new StorageHostingSource(big, { maxBytes: 30 }).pull(OWNER, "padel", tmp)).rejects.toThrow(/too much to host/);
    await expect(new StorageHostingSource(big, { maxFileBytes: 10 }).pull(OWNER, "padel", tmp)).rejects.toThrow(/larger than/);
    await expect(new StorageHostingSource(big, { maxFiles: 1 }).pull(OWNER, "padel", tmp)).rejects.toThrow(/too many to host/);
    await expect(new StorageHostingSource(store({})).pull(OWNER, "padel", tmp)).rejects.toThrow(/no files in the cloud/);
    await expect(new StorageHostingSource(store({})).pull(OWNER, "padel", tmp)).rejects.toBeInstanceOf(HostingError);
  });

  it("refuses names that are not an owner and a project", async () => {
    for (const [o, p] of [["x", "padel"], [OWNER, "../x"], [OWNER, ""], [`${OWNER}/..`, "p"]] as const) await expect(new StorageHostingSource(store({})).pull(o, p, tmp)).rejects.toThrow(/cannot be hosted/);
  });
});
