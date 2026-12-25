import { createHash as nodeHash } from "node:crypto";
import nodePath from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A localStorage for the virtual file system, installed before it loads.
class MemoryStorage {
  private readonly map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

async function fresh(storage = new MemoryStorage()) {
  vi.resetModules();
  vi.stubGlobal("localStorage", storage);
  const fs = (await import("./fs")).default;
  return { fs, storage };
}

describe("virtual file system", () => {
  beforeEach(() => vi.unstubAllGlobals());

  it("writes, reads, lists, renames and removes files", async () => {
    const { fs } = await fresh();
    fs.mkdirSync("/web/userData/chats", { recursive: true });
    fs.writeFileSync("/web/userData/chats/a.json", JSON.stringify({ hello: "world" }));
    expect(JSON.parse(fs.readFileSync("/web/userData/chats/a.json", "utf8") as string)).toEqual({ hello: "world" });
    expect(fs.readdirSync("/web/userData/chats")).toEqual(["a.json"]);
    fs.renameSync("/web/userData/chats/a.json", "/web/userData/chats/b.json");
    expect(fs.existsSync("/web/userData/chats/a.json")).toBe(false);
    expect(fs.statSync("/web/userData/chats/b.json")!.isFile()).toBe(true);
    fs.rmSync("/web/userData/chats", { recursive: true });
    expect(fs.existsSync("/web/userData/chats/b.json")).toBe(false);
  });

  it("refuses what Node refuses", async () => {
    const { fs } = await fresh();
    expect(() => fs.readFileSync("/nope.txt")).toThrow(/ENOENT/);
    expect(() => fs.writeFileSync("/no/such/dir/file.txt", "x")).toThrow(/ENOENT/);
    fs.mkdirSync("/d");
    fs.writeFileSync("/d/f", "x");
    expect(() => fs.rmSync("/d")).toThrow(/ENOTEMPTY/);
    expect(() => fs.writeFileSync("/d/f", "y", { flag: "wx" })).toThrow(/EEXIST/);
    expect(() => fs.symlinkSync()).toThrow(/desktop only/);
  });

  it("keeps files across a reload of the page", async () => {
    const storage = new MemoryStorage();
    const first = await fresh(storage);
    first.fs.mkdirSync("/web/userData/teams", { recursive: true });
    first.fs.writeFileSync("/web/userData/teams/session.bin", new Uint8Array([1, 2, 3, 250]));
    const second = await fresh(storage);
    expect([...(second.fs.readFileSync("/web/userData/teams/session.bin") as Uint8Array)]).toEqual([1, 2, 3, 250]);
    expect(second.fs.readdirSync("/web/userData")).toContain("teams");
  });
});

describe("path", () => {
  it("follows Node's POSIX rules", async () => {
    const path = (await import("./path")).default as unknown as typeof nodePath.posix;
    for (const args of [["/a", "b", "../c"], ["a", "", "b/"], ["/a/./b", ".."]]) expect(path.join(...args)).toBe(nodePath.posix.join(...args));
    expect(path.resolve("/a/b", "../c", "d")).toBe(nodePath.posix.resolve("/a/b", "../c", "d"));
    expect(path.relative("/a/b/c", "/a/d")).toBe(nodePath.posix.relative("/a/b/c", "/a/d"));
    expect(path.dirname("/a/b/c.txt")).toBe("/a/b");
    expect(path.basename("/a/b/c.txt", ".txt")).toBe("c");
    expect(path.extname("/a/b/c.tar.gz")).toBe(".gz");
  });
});

describe("Buffer and crypto", () => {
  it("encodes like Node's Buffer", async () => {
    const { Buffer: WebBuffer } = await import("./buffer");
    const text = "Orqestra ✓ åäö";
    for (const enc of ["base64", "base64url", "hex", "utf8"] as const) {
      expect(WebBuffer.from(text).toString(enc)).toBe(Buffer.from(text).toString(enc));
      expect(WebBuffer.from(Buffer.from(text).toString(enc), enc).toString()).toBe(text);
    }
    expect(WebBuffer.concat([WebBuffer.from("ab"), WebBuffer.from("cd")]).toString()).toBe("abcd");
    expect(WebBuffer.byteLength("åäö")).toBe(Buffer.byteLength("åäö"));
  });

  it("hashes like node:crypto", async () => {
    const crypto = await import("./crypto");
    expect(crypto.createHash("sha256").update("abc").digest("hex")).toBe(nodeHash("sha256").update("abc").digest("hex"));
    expect(crypto.createHash("sha512").update("abc").digest("base64")).toBe(nodeHash("sha512").update("abc").digest("base64"));
    expect(crypto.randomBytes(16)).toHaveLength(16);
  });
});

describe("Electron in the page", () => {
  it("answers invoke through the handler and reaches the window's listeners", async () => {
    vi.resetModules();
    vi.stubGlobal("localStorage", new MemoryStorage());
    const electron = await import("./electron");
    const seen: unknown[] = [];
    electron.ipcRenderer.on("chat:event", (_e, message) => seen.push(message));
    electron.ipcMain.handle("chat:send", (event, payload) => {
      // Main-process code sends only to the window that asked (chat-ipc.ts compares these two).
      const window = electron.BrowserWindow.getAllWindows()[0]!;
      expect(window.webContents).toBe(event.sender);
      event.sender.send("chat:event", { got: payload });
      return { ok: true };
    });
    const input = { text: "hi" };
    await expect(electron.ipcRenderer.invoke("chat:send", input)).resolves.toEqual({ ok: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([{ got: { text: "hi" } }]);
    // A copy crosses, as in Electron: the window's object is never shared with "main".
    expect((seen[0] as { got: unknown }).got).not.toBe(input);
  });

  it("says that a feature without a handler needs the desktop app", async () => {
    vi.resetModules();
    vi.stubGlobal("localStorage", new MemoryStorage());
    const electron = await import("./electron");
    await expect(electron.ipcRenderer.invoke("folders:choose")).rejects.toThrow(/desktop app/);
  });
});

describe("zlib in the web app", () => {
  it("inflates raw deflate data like Node, asynchronously, and stops past maxOutputLength", async () => {
    const nodeZlib = await import("node:zlib");
    const { inflateRaw, inflateRawSync } = await import("./zlib");
    const { Buffer: WebBuffer } = await import("./buffer");
    const unpack = (data: Uint8Array, options: { maxOutputLength?: number } = {}) => new Promise<Uint8Array>((resolve, reject) => inflateRaw(data, options, (error, result) => (error ? reject(error) : resolve(result!))));
    const texts = ["", "hello", "Rent is due on the first day. ".repeat(4000), Array.from({ length: 70_000 }, (_, i) => String.fromCharCode(32 + ((i * 7919) % 95))).join("")];
    for (const text of texts) {
      for (const level of [0, 1, 9]) {
        const packed = nodeZlib.deflateRawSync(Buffer.from(text), { level });
        const out = await unpack(new Uint8Array(packed));
        expect(out).toBeInstanceOf(WebBuffer);
        expect(Buffer.from(out).toString()).toBe(text);
      }
    }
    const big = nodeZlib.deflateRawSync(Buffer.from("x".repeat(5000)));
    await expect(unpack(new Uint8Array(big), { maxOutputLength: 10 })).rejects.toThrow(RangeError);
    await expect(unpack(new Uint8Array([1, 2, 3, 4, 5]))).rejects.toThrow();
    // The synchronous calls stay desktop only.
    expect(() => inflateRawSync()).toThrow(/not available in the web app/);
  });

  it("computes CRC-32 like Node's zlib.crc32", async () => {
    const nodeZlib = await import("node:zlib");
    const { crc32 } = await import("./zlib");
    for (const text of ["", "hello", "Rent is due on the first day. åäö ".repeat(50)]) {
      expect(crc32(text)).toBe(nodeZlib.crc32(text));
      expect(crc32(new TextEncoder().encode(text))).toBe(nodeZlib.crc32(Buffer.from(text)));
    }
    expect(crc32("world", crc32("hello "))).toBe(nodeZlib.crc32("hello world"));
  });

  it("reads little-endian numbers like Node's Buffer", async () => {
    const { Buffer: WebBuffer } = await import("./buffer");
    const bytes = [0x50, 0x4b, 0x03, 0x04, 0xff, 0xee, 0xdd, 0xcc];
    const web = WebBuffer.from(bytes).subarray(2);
    const node = Buffer.from(bytes).subarray(2);
    expect(web.readUInt16LE(0)).toBe(node.readUInt16LE(0));
    expect(web.readUInt32LE(2)).toBe(node.readUInt32LE(2));
    expect(WebBuffer.from(bytes).readUInt32LE(0)).toBe(0x04034b50);
    expect(() => web.readUInt32LE(4)).toThrow(RangeError);
    const written = WebBuffer.alloc(8);
    const expected = Buffer.alloc(8);
    expect(written.writeUInt16LE(0x0800, 1)).toBe(expected.writeUInt16LE(0x0800, 1));
    expect(written.writeUInt32LE(0xedb88320, 3)).toBe(expected.writeUInt32LE(0xedb88320, 3));
    expect([...written]).toEqual([...expected]);
  });
});

