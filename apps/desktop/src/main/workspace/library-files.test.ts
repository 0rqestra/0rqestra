import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listFiles } from "../team/workspace.js";
import { libraryHidden, listLibrary, pictureAt, projectMenuFile, projectMenuFiles, readLibraryFile } from "./library-files.js";

// What of a project's Library may reach a model: listed and read by path, never a secret, never anything
// that leads outside the folder.

let dir: string;
let root: string;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
beforeEach(() => {
  dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "orq-library-files-")));
  root = path.join(dir, "library");
  for (const d of ["docs", "design", "node_modules/dep", ".git", "build"]) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(root, "README.md"), "hello\n");
  fs.writeFileSync(path.join(root, "docs", "api.md"), "# API\n".repeat(10));
  fs.writeFileSync(path.join(root, "design", "logo.png"), PNG);
  fs.writeFileSync(path.join(root, "node_modules", "dep", "index.js"), "x");
  fs.writeFileSync(path.join(root, ".git", "config"), "x");
  fs.writeFileSync(path.join(root, ".env"), "KEY=1");
  fs.writeFileSync(path.join(root, "id_rsa"), "key");
  fs.writeFileSync(path.join(root, "data.bin"), Buffer.from([1, 0, 2, 0, 3]));
  fs.writeFileSync(path.join(dir, "outside.txt"), "outside");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function fileLink(target: string, at: string): boolean {
  try {
    fs.symlinkSync(target, at, "file");
    return true;
  } catch {
    return false; // Windows without developer mode: symbolic file links need admin rights.
  }
}

describe("listing the Library", () => {
  it("lists files with their sizes, shallow ones first, without secrets, dependencies or git data", () => {
    const { files, more } = listLibrary(root, 100);
    expect(files.map((f) => f.path)).toEqual(["README.md", "data.bin", "design/logo.png", "docs/api.md"]);
    expect(files[0]).toEqual({ path: "README.md", size: 6 });
    expect(more).toBe(false);
  });
  it("stops at the limit and says that there is more, and lists nothing for a missing folder", () => {
    expect(listLibrary(root, 2)).toMatchObject({ files: [{ path: "README.md" }, { path: "data.bin" }], more: true });
    expect(listLibrary(path.join(dir, "gone"), 5)).toEqual({ files: [], more: false });
  });
  it("does not list or follow links", () => {
    if (!fileLink(path.join(dir, "outside.txt"), path.join(root, "linked.txt"))) return;
    expect(listLibrary(root, 100).files.map((f) => f.path)).not.toContain("linked.txt");
    expect(readLibraryFile(root, "linked.txt", 100)).toMatchObject({ kind: "refused" });
  });
});

describe("reading a Library file", () => {
  it("gives text cut to fit, and says what a picture or a binary is", () => {
    expect(readLibraryFile(root, "docs/api.md", 1000)).toMatchObject({ kind: "text", path: "docs/api.md", content: expect.stringContaining("# API") });
    const cut = readLibraryFile(root, "docs/api.md", 12);
    expect(cut.kind === "text" && cut.content).toBe("# API\n# API\n\n[... cut to fit ...]");
    expect(readLibraryFile(root, "design/logo.png", 1000)).toMatchObject({ kind: "image", mediaType: "image/png", size: PNG.length, file: path.join(root, "design", "logo.png") });
    expect(readLibraryFile(root, "data.bin", 1000)).toMatchObject({ kind: "refused", reason: expect.stringMatching(/not a text file/) });
  });
  it("refuses secrets, folders, missing files and paths outside", () => {
    for (const bad of [".env", "id_rsa", ".git/config", "docs", "nope.md", "../outside.txt", "C:\\x", ""]) {
      expect(readLibraryFile(root, bad, 100), bad).toMatchObject({ kind: "refused" });
    }
  });
  it("knows which paths are hidden", () => {
    expect([".env", "config/.env.local", ".git/HEAD", "a/node_modules/x.js", "key.pem"].every(libraryHidden)).toBe(true);
    expect(["README.md", "docs/env.md", ".env.example", ".github/workflows/ci.yml"].some(libraryHidden)).toBe(false);
  });
});

describe("pictures", () => {
  it("recognizes a picture by its content, not its name", () => {
    expect(pictureAt(path.join(root, "design", "logo.png"))).toEqual({ mediaType: "image/png", size: PNG.length });
    fs.writeFileSync(path.join(root, "fake.png"), "not a picture");
    expect(pictureAt(path.join(root, "fake.png"))).toBeNull();
    expect(pictureAt(path.join(root, "gone.png"))).toBeNull();
  });
});

describe("the files the + menu offers", () => {
  it("lists the Library's files first, then the app folder's others, and attaches from the right one", () => {
    const app = path.join(dir, "app");
    fs.mkdirSync(app);
    fs.writeFileSync(path.join(app, "report.md"), "from the team");
    fs.writeFileSync(path.join(app, "README.md"), "from the app");
    const files = projectMenuFiles(root, app, 200);
    expect(files).toContain("docs/api.md");
    expect(files).toContain("report.md");
    expect(files.filter((f) => f === "README.md")).toHaveLength(1);
    expect(files).not.toContain(".env");
    expect(projectMenuFile(root, app, "README.md")).toBe(path.join(root, "README.md"));
    expect(projectMenuFile(root, app, "report.md")).toBe(path.join(app, "report.md"));
    expect(() => projectMenuFile(root, app, "../outside.txt")).toThrow();
    expect(projectMenuFiles(root, app, 2)).toHaveLength(2);
  });

  it("keeps to the app folder when the Library is that folder, or there is none", () => {
    expect(projectMenuFiles(root, root, 200)).toEqual(listFiles(root, 200));
    expect(projectMenuFiles(null, root, 200)).toEqual(listFiles(root, 200));
    expect(projectMenuFile(null, root, "README.md")).toBe(path.join(root, "README.md"));
  });
});
