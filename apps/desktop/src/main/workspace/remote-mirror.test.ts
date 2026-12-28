import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
