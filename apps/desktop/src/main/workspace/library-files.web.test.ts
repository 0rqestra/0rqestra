import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readLibraryFile } from "./library-files.js";

// The web version's file system (apps/web/src/shims/fs.ts) cannot open a file and read a part of it.
vi.mock("node:fs", async (original) => {
  const real = (await original<{ default: typeof import("node:fs") }>()).default;
  const unavailable = () => { throw new Error("not available in the web app (desktop only)."); };
  return { default: { ...real, openSync: unavailable, readSync: unavailable } };
});

describe("the Library in the web version", () => {
  it("still recognizes a picture and reads a text file", () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-library-web-")));
    try {
      fs.writeFileSync(path.join(dir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]));
      fs.writeFileSync(path.join(dir, "api.md"), "GET /orders\n");
      expect(readLibraryFile(dir, "logo.png", 100)).toMatchObject({ kind: "image", mediaType: "image/png" });
      expect(readLibraryFile(dir, "api.md", 100)).toMatchObject({ kind: "text", content: "GET /orders\n" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
