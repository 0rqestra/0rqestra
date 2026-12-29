import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIBRARY_LIMITS, ProjectLibrary, safeFolder, safeName } from "./library";

let root: string, outside: string, lib: ProjectLibrary;
const bytes = (s: string) => new TextEncoder().encode(s);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
beforeEach(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "orq-lib-"));
  root = path.join(base, "project");
  outside = path.join(base, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret.txt"), "no");
  lib = new ProjectLibrary((id) => { if (id !== "p1") throw new Error("Unknown project."); return root; });
});
afterEach(() => fs.rmSync(path.dirname(root), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("Workspace Library", () => {
  it("shows nothing under the file's name if the app dies while it is being written", () => {
    const write = fs.writeFileSync;
    const spies = [
      vi.spyOn(fs, "writeFileSync").mockImplementation((file, data, options) => {
        write(file, (data as Uint8Array).subarray(0, 4), options);
        throw new Error("the process is gone");
      }),
      vi.spyOn(fs, "rmSync").mockImplementation(() => {}), // nothing gets to clean up
    ];
    try {
      expect(() => lib.add("p1", "", [{ name: "video.bin", bytes: PNG }])).toThrow();
    } finally { spies.forEach((spy) => spy.mockRestore()); }
    expect(fs.existsSync(path.join(root, "video.bin"))).toBe(false);
    expect(lib.list("p1", "").entries).toEqual([]);
  });

  it("still adds files, and replaces none, on a disk without hard links", () => {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "notes.md"), "mine");
    const spy = vi.spyOn(fs, "linkSync").mockImplementation(() => { throw Object.assign(new Error("not supported"), { code: "ENOTSUP" }); });
    try {
      expect(lib.add("p1", "", [{ name: "notes.md", bytes: bytes("new") }]).added).toEqual(["notes (2).md"]);
    } finally { spy.mockRestore(); }
    expect(fs.readFileSync(path.join(root, "notes.md"), "utf8")).toBe("mine");
    expect(fs.readFileSync(path.join(root, "notes (2).md"), "utf8")).toBe("new");
    expect(fs.readdirSync(root).sort()).toEqual(["notes (2).md", "notes.md"]);
  });

  it("leaves no half-written file when an import stops, and says which files were added", () => {
    const write = fs.writeFileSync;
    const spy = vi.spyOn(fs, "writeFileSync").mockImplementation((file, data, options) => {
      if ((data as Uint8Array).byteLength !== PNG.byteLength) return write(file, data, options);
      write(file, (data as Uint8Array).subarray(0, 4), options);
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    });
    try {
      expect(() => lib.add("p1", "", [{ name: "notes.md", bytes: bytes("a") }, { name: "photo.png", bytes: PNG }, { name: "last.md", bytes: bytes("c") }])).toThrow(/photo\.png could not be added: ENOSPC.*Added before it: notes\.md\./);
    } finally { spy.mockRestore(); }
    expect(fs.readdirSync(root)).toEqual(["notes.md"]);
  });

  it("adds picked or dropped files without overwriting and lists folders first", () => {
    expect(lib.list("p1", "").entries).toEqual([]);
    lib.makeFolder("p1", "", "images");
    expect(lib.add("p1", "", [{ name: "notes.md", bytes: bytes("a") }, { name: "notes.md", bytes: bytes("b") }]).added).toEqual(["notes.md", "notes (2).md"]);
    expect(lib.add("p1", "images", [{ name: "logo.png", bytes: PNG.buffer }]).added).toEqual(["images/logo.png"]);
    expect(fs.readFileSync(path.join(root, "notes.md"), "utf8")).toBe("a");
    const top = lib.list("p1", "");
    expect(top.entries.map((e) => [e.name, e.kind])).toEqual([["images", "folder"], ["notes (2).md", "file"], ["notes.md", "file"]]);
    expect(lib.list("p1", "images").entries[0]).toMatchObject({ path: "images/logo.png", image: true, size: PNG.byteLength });
  });

  it("previews images only, renames and gives the path to move to the trash", () => {
    lib.add("p1", "", [{ name: "logo.png", bytes: PNG }, { name: "a.txt", bytes: bytes("x") }]);
    expect(lib.preview("p1", "logo.png").dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(() => lib.preview("p1", "a.txt")).toThrow(/Only images/);
    expect(lib.rename("p1", "a.txt", "b.txt").path).toBe("b.txt");
    expect(() => lib.rename("p1", "b.txt", "logo.png")).toThrow(/already exists/);
    expect(lib.pathToRemove("p1", "b.txt")).toBe(path.join(fs.realpathSync(root), "b.txt"));
    expect(() => lib.pathToRemove("p1", "")).toThrow(/cannot be removed/);
  });

  it("renames only the letter case, but never onto another file whose name differs in letter case", () => {
    lib.add("p1", "", [{ name: "notes.md", bytes: bytes("a") }]);
    expect(lib.rename("p1", "notes.md", "Notes.md").path).toBe("Notes.md");
    expect(fs.readdirSync(root)).toEqual(["Notes.md"]);
    // Only a disk that tells the two names apart can hold both.
    if (fs.existsSync(path.join(root, "notes.md"))) return;
    fs.writeFileSync(path.join(root, "notes.md"), "b");
    expect(() => lib.rename("p1", "notes.md", "Notes.md")).toThrow(/already exists/);
    expect(fs.readFileSync(path.join(root, "Notes.md"), "utf8")).toBe("a");
    expect(fs.readFileSync(path.join(root, "notes.md"), "utf8")).toBe("b");
  });

  it("renames only the letter case on a disk that takes both names for the same file", () => {
    lib.add("p1", "", [{ name: "notes.md", bytes: bytes("a") }]);
    const real = fs.lstatSync;
    const any = (file: fs.PathLike) => path.join(path.dirname(String(file)), path.basename(String(file)).toLowerCase());
    const spy = vi.spyOn(fs, "lstatSync").mockImplementation(((file: fs.PathLike, ...rest: []) => real(any(file), ...rest)) as never);
    try { expect(lib.rename("p1", "notes.md", "NOTES.md").path).toBe("NOTES.md"); } finally { spy.mockRestore(); }
    expect(fs.readdirSync(root)).toEqual(["NOTES.md"]);
  });

  it("never renames onto a link, also not one that leads nowhere", () => {
    lib.add("p1", "", [{ name: "a.txt", bytes: bytes("a") }]);
    fs.symlinkSync(path.join(outside, "gone"), path.join(root, "link"), "junction");
    expect(() => lib.rename("p1", "a.txt", "link")).toThrow(/already exists/);
    expect(fs.lstatSync(path.join(root, "link")).isSymbolicLink()).toBe(true);
  });

  it("never reaches outside the project's folder, also not through a link", () => {
    lib.list("p1", "");
    expect(() => lib.list("p1", "../outside")).toThrow();
    expect(() => lib.add("p1", "", [{ name: "../x.txt", bytes: bytes("x") }])).toThrow(/cannot be used/);
    fs.symlinkSync(outside, path.join(root, "link"), "junction");
    expect(() => lib.list("p1", "link")).toThrow(/outside/);
    expect(() => lib.add("p1", "link", [{ name: "x.txt", bytes: bytes("x") }])).toThrow(/outside/);
    expect(() => lib.preview("p1", "link/secret.png")).toThrow();
    // Removing the link removes the link, never the folder it points to.
    expect(lib.pathToRemove("p1", "link")).toBe(path.join(fs.realpathSync(root), "link"));
    expect(() => lib.list("p1", "", )).not.toThrow();
    expect(() => lib.list("p2", "")).toThrow(/Unknown project/);
  });

  it("refuses names Windows or the tools keep, and too many or too large files", () => {
    for (const bad of ["", "..", "a/b", "con", "nul.txt", "x.", "a:b", ".git", "node_modules"]) expect(() => safeName(bad)).toThrow();
    expect(safeFolder("a\\b//c")).toBe("a/b/c");
    expect(() => lib.add("p1", "", [])).toThrow(/Choose files/);
    expect(() => lib.add("p1", "", Array.from({ length: LIBRARY_LIMITS.filesPerAdd + 1 }, (_, i) => ({ name: `${i}.txt`, bytes: bytes("x") })))).toThrow(/at most/);
    expect(() => lib.add("p1", "", [{ name: "a.txt", bytes: "not bytes" }])).toThrow(/could not be read/);
  });

  it("hides version control and dependency folders", () => {
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "README.md"), "x");
    expect(lib.list("p1", "").entries.map((e) => e.name)).toEqual(["README.md"]);
  });
});

describe("version control, dependency folders and the app's own state", () => {
  it("are hidden and refused however their names are written: Windows and macOS take .GIT for .git", () => {
    fs.mkdirSync(path.join(root, ".GIT"), { recursive: true });
    fs.mkdirSync(path.join(root, "Node_Modules"));
    fs.writeFileSync(path.join(root, ".GIT", "config"), "[core]");
    fs.writeFileSync(path.join(root, ".ds_store"), "x");
    fs.writeFileSync(path.join(root, ".gitignore"), "x");
    expect(lib.list("p1", "").entries.map((e) => e.name)).toEqual([".gitignore"]);
    for (const name of [".GIT", ".Git", "NODE_MODULES", ".Orqestra", ".ds_store", "thumbs.db"]) expect(() => safeName(name), name).toThrow(/kept by Orqestra/);
    expect(() => lib.add("p1", ".GIT/hooks", [{ name: "pre-commit", bytes: bytes("x") }])).toThrow(/kept by Orqestra/);
    expect(() => lib.pathToRemove("p1", ".GIT/config")).toThrow(/kept by Orqestra/);
    expect(() => lib.makeFolder("p1", "", ".Git")).toThrow(/kept by Orqestra/);
  });
});
