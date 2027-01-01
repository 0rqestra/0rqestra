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
    await expect(new StorageHostingSource(store({})).pull(OWNER, "padel", tmp)).rejects.toThrow(/on your computer only/);
    await expect(new StorageHostingSource(store({})).pull(OWNER, "padel", tmp)).rejects.toBeInstanceOf(HostingError);
  });

  it("never leaves out a listed file it cannot read", async () => {
    const s = store({ [`${OWNER}/padel/a.txt`]: "a", [`${OWNER}/padel/data.json`]: "{}" });
    const get = s.get.bind(s);
    s.get = (key) => (key.endsWith("data.json") ? Promise.resolve(null) : get(key));
    await expect(new StorageHostingSource(s).pull(OWNER, "padel", tmp)).rejects.toThrow(/data\.json could not be read/);
    await expect(new StorageHostingSource(s).pull(OWNER, "padel", tmp)).rejects.toBeInstanceOf(HostingError);
  });

  it("starts over when a listed file was removed before it was read, and keeps nothing of the old list", async () => {
    const files: Record<string, string> = { [`${OWNER}/padel/a.txt`]: "a", [`${OWNER}/padel/src/old.js`]: "old" };
    const s = store(files);
    const get = s.get.bind(s);
    // Renamed while the deploy copies.
    s.get = (key) => {
      if (key.endsWith("old.js")) {
        delete files[key];
        files[`${OWNER}/padel/src/new.js`] = "new";
      }
      return get(key);
    };
    await new StorageHostingSource(s).pull(OWNER, "padel", tmp);
    expect(fs.readdirSync(path.join(tmp, "src"))).toEqual(["new.js"]);
    expect(fs.readFileSync(path.join(tmp, "a.txt"), "utf8")).toBe("a");
  });

  it("never copies a file that holds passwords or keys, and keeps example env files", async () => {
    const names = [".env", ".env.local", "api/.env", "server.pem", "x.key", ".npmrc", ".netrc", "credentials.json", "id_rsa", ".env.example", "id_rsa.pub", "a.js"];
    const s = store(Object.fromEntries(names.map((n) => [`${OWNER}/padel/${n}`, "x"])));
    await new StorageHostingSource(s).pull(OWNER, "padel", tmp);
    expect(fs.readdirSync(tmp).sort()).toEqual([".env.example", "a.js", "id_rsa.pub"]);
    expect(s.got.sort()).toEqual([".env.example", "a.js", "id_rsa.pub"].map((n) => `${OWNER}/padel/${n}`));
  });

  it("fails, and does not deploy an empty project, when the files can no longer be listed halfway", async () => {
    let lost = false;
    const s: StorageLike = {
      list: () => Promise.resolve(lost ? [] : [`${OWNER}/padel/a.js`]),
      get: () => ((lost = true), Promise.resolve(null)),
    };
    await expect(new StorageHostingSource(s).pull(OWNER, "padel", tmp)).rejects.toThrow(/could no longer be listed/);
  });

  it("refuses names that are not an owner and a project", async () => {
    for (const [o, p] of [["x", "padel"], [OWNER, "../x"], [OWNER, ""], [`${OWNER}/..`, "p"]] as const) await expect(new StorageHostingSource(store({})).pull(o, p, tmp)).rejects.toThrow(/cannot be hosted/);
  });
});
