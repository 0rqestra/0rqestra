import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    for (const bad of ["", "..", "a/b", "con", "nul.txt", "x.", "a:b", ".git", ".Git", "GIT~1", "node_modules", "Node_Modules"]) expect(() => safeName(bad), bad).toThrow();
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

  it("reaches them through a link in the project no more than by name", () => {
    fs.mkdirSync(path.join(root, ".git", "info"), { recursive: true });
    fs.mkdirSync(path.join(root, "docs"));
    fs.symlinkSync(path.join(root, ".git"), path.join(root, "g"), "junction");
    fs.symlinkSync(path.join(root, "docs"), path.join(root, "d"), "junction");
    for (const p of ["g", "g/info"]) {
      expect(() => lib.list("p1", p), p).toThrow(/kept by/);
      expect(() => lib.add("p1", p, [{ name: "x.txt", bytes: bytes("x") }]), p).toThrow(/kept by/);
      expect(() => lib.makeFolder("p1", p, "x"), p).toThrow(/kept by/);
    }
    expect(() => lib.rename("p1", "g/info", "x")).toThrow(/kept by/);
    expect(() => lib.pathToRemove("p1", "g/info")).toThrow(/kept by/);
    expect(lib.add("p1", "d", [{ name: "x.txt", bytes: bytes("x") }]).added).toEqual(["d/x.txt"]);
  });
});
